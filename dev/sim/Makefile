# opzsim — zoon's OP-Z engine host simulator (dev/sim/README.md).
#
#   make -C dev/sim                     build/opzsim
#   make -C dev/sim engine ENGINE_DIR=DIR OUT=FILE.dylib [GEN_DIR=DIR]
#                                       an engine (every .c in DIR) built for the host, freestanding
#   make -C dev/sim test                host self-tests (tests/fixtures) and the SDK templates against their goldens
#   make -C dev/sim wasm ENGINE_DIR=DIR OUT=FILE.wasm [GEN_DIR=DIR]
#                                       an engine linked with the host as WebAssembly (needs LLVM, wasm-ld, wasi-libc)
#   make -C dev/sim pool ENGINE_DIR=DIR OUT=FILE [GEN_DIR=DIR] [DEFINES="-DNAME[=V] ..."]
#                                       an effect counting its pool's traffic per block (pool/pool.c; opz cycles)
#   make -C dev/sim clean
#
# GEN_DIR holds the engine's generated headers (opz_tweak_defs.h, from plug.json "tweaks"): the dev CLI writes it.
# The dev CLI (`npm run opz -- sim|golden|check|wasm`) drives these targets.

ifeq ($(origin CC),default)
CC      := clang
endif
BUILD   := build
SDK     := ../sdk/include
# A release pin applies to the engine, not the host model or the pool counter.
ENGINE_SDK ?= $(SDK)
CFLAGS  := -std=c11 -D_DEFAULT_SOURCE -O2 -Wall -Wextra -ffp-contract=off -I$(SDK)
# Engines: freestanding and integer only, like the device build. -nostdlib makes a libc call (memset, printf, ...)
# fail the link, as it does on the device; -ffp-contract=off keeps any stray float maths the same on every machine.
ENGINE_CFLAGS := -std=c11 -O2 -Wall -Wextra -ffreestanding -fno-builtin -fno-common -ffp-contract=off \
                 -fno-stack-protector -I"$(ENGINE_SDK)"
# Engines are loaded with dlopen: a Mach-O dylib on macOS, a shared object elsewhere (the .dylib name is kept).
# Recent macOS linkers refuse a dylib without libSystem, so there it is linked in. On both, LINK_CHECK refuses any
# symbol the engine imports (a libc call, a compiler-generated memset): nothing an OP-Z has, and nothing a community
# engine's code may reach on the machine that tests it (dlopen would resolve it from the host otherwise).
ifeq ($(shell uname -s),Darwin)
ENGINE_LDFLAGS := -dynamiclib -nostdlib -lSystem
LINK_CHECK = @u=$$(nm -u "$(1)" | grep -v '^dyld_stub_binder$$'); test -z "$$u" || { echo "error   $(1): the \
	engine calls $$(echo $$u) (no libc on the OP-Z)"; rm -f "$(1)"; exit 1; }
SIM_LIBS :=
else
ENGINE_CFLAGS += -fPIC
ENGINE_LDFLAGS := -shared -nostdlib
LINK_CHECK = @u=$$(nm -D --undefined-only "$(1)" | awk '{ print $$NF }'); test -z "$$u" || { echo "error   $(1): \
	the engine calls $$(echo $$u) (no libc on the OP-Z)"; rm -f "$(1)"; exit 1; }
SIM_LIBS := -ldl
endif

SIM_SRC   := $(wildcard src/*.c)
SIM_DEPS  := $(SIM_SRC) src/host.h $(wildcard $(SDK)/*.h)
FIXTURES  := $(patsubst tests/fixtures/%.c,$(BUILD)/fixtures/%.dylib,$(wildcard tests/fixtures/*.c))
TEMPLATES := synth drum fx master

.PHONY: all engine pool test templates fixtures wasm wasm-check wasm-cc clean

all: $(BUILD)/opzsim

$(BUILD)/opzsim: $(SIM_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -o $@ $(SIM_SRC) -lm $(SIM_LIBS)

engine:
	@test -n "$(ENGINE_DIR)" -a -n "$(OUT)" || { echo "usage: make engine ENGINE_DIR=DIR OUT=FILE.dylib"; exit 2; }
	@ls "$(ENGINE_DIR)"/*.c >/dev/null 2>&1 || { echo "engine: no .c file in $(ENGINE_DIR)"; exit 2; }
	@mkdir -p "$(dir $(OUT))"
	$(CC) $(ENGINE_CFLAGS) -I"$(ENGINE_DIR)" $(if $(GEN_DIR),-I"$(GEN_DIR)") $(ENGINE_LDFLAGS) -o "$(OUT)" \
		"$(ENGINE_DIR)"/*.c
	$(call LINK_CHECK,$(OUT))

# The engine instrumented (every load and store calls pool.c's counters, no sanitizer runtime), pool.c not. Not
# vectorised: the sanitizer doesn't see NEON's interleaving stores (st2), and the Blackfin has none.
pool:
	@test -n "$(ENGINE_DIR)" -a -n "$(OUT)" || { echo "usage: make pool ENGINE_DIR=DIR OUT=FILE"; exit 2; }
	@mkdir -p "$(OUT).obj"
	@for f in "$(ENGINE_DIR)"/*.c; do \
		$(CC) $(ENGINE_CFLAGS) -w -fno-vectorize -fno-slp-vectorize -fsanitize=thread $(DEFINES) -I"$(ENGINE_DIR)" $(if $(GEN_DIR),-I"$(GEN_DIR)") \
			-c "$$f" -o "$(OUT).obj/$$(basename "$$f" .c).o" || exit 1; \
	done
	$(CC) $(CFLAGS) -o "$(OUT)" pool/pool.c "$(OUT).obj"/*.o

$(BUILD)/fixtures/%.dylib: tests/fixtures/%.c $(wildcard tests/fixtures/*.h) $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)/fixtures
	$(CC) $(ENGINE_CFLAGS) $(ENGINE_LDFLAGS) -o $@ $<
	$(call LINK_CHECK,$@)

$(BUILD)/templates/%.dylib: ../sdk/templates/%/engine.c $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)/templates
	$(CC) $(ENGINE_CFLAGS) $(ENGINE_LDFLAGS) -o $@ $<
	$(call LINK_CHECK,$@)

$(BUILD)/fxmodels: tests/fxmodels.c src/fdn.c src/fxmodel.c src/callbacks.c src/host.h $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Isrc -o $@ tests/fxmodels.c src/fdn.c src/fxmodel.c src/callbacks.c -lm

$(BUILD)/arpmodel: tests/arpmodel.c src/arp.c src/host.h $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Isrc -o $@ tests/arpmodel.c src/arp.c

$(BUILD)/lfomodel: tests/lfomodel.c src/lfo.c src/callbacks.c src/host.h $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Isrc -o $@ tests/lfomodel.c src/lfo.c src/callbacks.c -lm

$(BUILD)/fxcolor: tests/fxcolor.c src/drive.c src/chorus.c src/osdsp.c src/callbacks.c src/host.h $(wildcard $(SDK)/*.h)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -Isrc -o $@ tests/fxcolor.c src/drive.c src/chorus.c src/osdsp.c src/callbacks.c -lm

fixtures: $(FIXTURES)
templates: $(TEMPLATES:%=$(BUILD)/templates/%.dylib)

test: all fixtures templates $(BUILD)/fxmodels $(BUILD)/fxcolor $(BUILD)/arpmodel $(BUILD)/lfomodel
	@sh tests/run.sh $(BUILD)

# ---- WebAssembly: the host and one engine in one module, for an in-browser preview ---------------------------------
# Needs clang with the wasm32 target, wasm-ld, a WASI sysroot and compiler-rt for wasm32. The pinned wasi-sdk
# (../toolchain/wasi-sdk.sh, into $OPZ_WASI_SDK or ~/opt/wasi-sdk) when installed: CI's, the reference for the committed
# dist/<name>.wasm. Else Homebrew's (brew install llvm lld wasi-libc wasi-runtimes). Override WASM_CC, WASM_LD,
# WASI_SYSROOT for other installs.
WASI_SDK     ?= $(or $(OPZ_WASI_SDK),$(HOME)/opt/wasi-sdk)
ifneq ($(wildcard $(WASI_SDK)/bin/clang),)
WASM_CC      ?= $(WASI_SDK)/bin/clang
WASM_LD      ?= $(WASI_SDK)/bin/wasm-ld
WASI_SYSROOT ?= $(WASI_SDK)/share/wasi-sysroot
endif
BREW_PREFIX  := $(shell brew --prefix 2>/dev/null || echo /opt/homebrew)
WASM_CC      ?= $(BREW_PREFIX)/opt/llvm/bin/clang
WASM_LD      ?= $(firstword $(wildcard $(BREW_PREFIX)/opt/lld/bin/wasm-ld $(BREW_PREFIX)/opt/llvm/bin/wasm-ld) wasm-ld)
WASI_SYSROOT ?= $(BREW_PREFIX)/share/wasi-sysroot
WASM_COMMON  := --target=wasm32-wasip1 --sysroot="$(WASI_SYSROOT)" -O2 -ffp-contract=off -D_DEFAULT_SOURCE
WASM_FLAGS   := $(WASM_COMMON) -I$(SDK) -Isrc
# --stack-first: the C stack sits below the static data, so overflowing it traps (out of bounds) instead of silently
# overwriting globals; recent wasm-ld does it by default (LLD 23), older ones place the stack after the data.
# --strip-debug: wasi-sdk's libraries carry the debug paths of the machine that built them, which differ between its
# macOS and Linux releases: without them a module is the same on both (and a third of the size).
WASM_LDFLAGS := -fuse-ld="$(WASM_LD)" -mexec-model=reactor -Wl,--stack-first -Wl,--export=malloc -Wl,--export=free \
                -Wl,--strip-debug

# The compiler the wasm builds use, for opz community verify to name it.
wasm-cc:
	@echo "$(WASM_CC)"

wasm-check:
	@"$(WASM_CC)" --print-targets 2>/dev/null | grep -q wasm32 || { echo "wasm: $(WASM_CC) has no wasm32 target" \
		"(dev/toolchain/wasi-sdk.sh, brew install llvm, or set WASM_CC)"; exit 3; }
	@command -v "$(WASM_LD)" >/dev/null 2>&1 || test -x "$(WASM_LD)" || { echo "wasm: wasm-ld not found" \
		"(dev/toolchain/wasi-sdk.sh, brew install lld, or set WASM_LD)"; exit 3; }
	@test -f "$(WASI_SYSROOT)/include/wasm32-wasip1/stdio.h" -o -f "$(WASI_SYSROOT)/include/stdio.h" || { echo \
		"wasm: no WASI sysroot at $(WASI_SYSROOT)" \
		"(dev/toolchain/wasi-sdk.sh, brew install wasi-libc, or set WASI_SYSROOT)"; exit 3; }
	@test -f "$$("$(WASM_CC)" --target=wasm32-wasip1 --sysroot="$(WASI_SYSROOT)" -print-libgcc-file-name)" || { echo \
		"wasm: no compiler-rt for wasm32 (dev/toolchain/wasi-sdk.sh, or brew install wasi-runtimes)"; exit 3; }

# OPZ_TWEAKS_LIVE: opz_tweak() reads websim's live table (ws_tweak) instead of the plug.json defaults.
# SOURCE_DIR (+ SOURCE_GEN_DIR): a synth engine linked in as well, to play into an effect under test (ws_source). Its
# files compile on their own, with the five entry points renamed opzsrc_* (engine.c finds them) and its tweaks at
# their plug.json defaults; the two engines may not share any other global name.
# FX1_DIR, FX2_DIR (+ FX1_GEN_DIR, FX2_GEN_DIR; FX1_NAME, FX2_NAME for messages, else the folder's): zoon effects
# linked the same way (opzfx1_*, opzfx2_*) to run on FX1 and FX2 beside the engine under test (ws_fx_engine); the
# same engine may be linked for both.
# Every build works in its own temporary folder next to OUT and moves the module over OUT once linked: builds running
# at the same time (the lab rebuilds an effect alone and with a source synth) never share a file, a failed build
# keeps the last good module, and a reader never sees a half-written one.
rename = -DinitModule=$(1)_initModule -Dinit=$(1)_init -DonNoteOn=$(1)_onNoteOn -DonNoteOff=$(1)_onNoteOff \
         -Drender=$(1)_render -DrenderFX=$(1)_renderFX -Dopz_genome=$(1)_opz_genome
# $(call linked,DIR,GEN_DIR,PREFIX): compile a linked engine's files into $$tmp/PREFIX-*.o
linked = $(if $(1),for f in "$(1)"/*.c; do "$(WASM_CC)" $(WASM_FLAGS) -std=c11 $(call rename,$(3)) -I"$(1)" \
         $(if $(2),-I"$(2)") -c "$$f" -o "$$tmp/$(3)-$$(basename "$$f" .c).o"; done;)
live = -DOPZ_TWEAKS_LIVE -I"$(ENGINE_DIR)" $(if $(GEN_DIR),-I"$(GEN_DIR)") \
       $(if $(FX1_DIR),-DWS_FX1_NAME='"$(or $(FX1_NAME),$(notdir $(FX1_DIR)))"') \
       $(if $(FX2_DIR),-DWS_FX2_NAME='"$(or $(FX2_NAME),$(notdir $(FX2_DIR)))"')
wasm: wasm-check
	@test -n "$(ENGINE_DIR)" -a -n "$(OUT)" || { echo "usage: make wasm ENGINE_DIR=DIR OUT=FILE.wasm [SOURCE_DIR=DIR]" \
		"[FX1_DIR=DIR] [FX2_DIR=DIR]"; exit 2; }
	@mkdir -p "$(dir $(OUT))"
	@set -e; tmp=$$(mktemp -d "$(dir $(OUT)).wasm-build.XXXXXX"); trap 'rm -rf "$$tmp"' EXIT; \
	$(call linked,$(SOURCE_DIR),$(SOURCE_GEN_DIR),opzsrc) \
	$(call linked,$(FX1_DIR),$(FX1_GEN_DIR),opzfx1) \
	$(call linked,$(FX2_DIR),$(FX2_GEN_DIR),opzfx2) \
	for f in "$(ENGINE_DIR)"/*.c; do \
		"$(WASM_CC)" $(WASM_COMMON) -I"$(ENGINE_SDK)" -Isrc -std=c11 $(live) -c "$$f" -o "$$tmp/engine-$$(basename "$$f" .c).o"; \
	done; \
	"$(WASM_CC)" $(WASM_FLAGS) -std=c11 $(live) $(WASM_LDFLAGS) -o "$$tmp/module.wasm" \
		$(filter-out src/opzsim.c,$(SIM_SRC)) wasm/websim.c "$$tmp"/*.o; \
	mv -f "$$tmp/module.wasm" "$(OUT)"

clean:
	rm -rf $(BUILD)
