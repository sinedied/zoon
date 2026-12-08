#!/bin/sh
# opzsim self-tests (make -C dev/sim test): every fixture engine must get the answer listed here, and every SDK
# template scenario must pass and render its golden hash (dev/sdk/templates/*/tests/golden/). Each fixture's, scenario's
# and model test's first comment says what it checks.
B=${1:-build}
SIM="$B/opzsim"
OUT="$B/test"
mkdir -p "$OUT"
failed=0
passed=0

check() { # check NAME ENGINE SCENARIO EXPECTED_EXIT [opzsim options...]
    name=$1 engine=$2 scn=$3 want=$4
    shift 4
    "$SIM" -e "$engine" --werror -j "$OUT/$name.json" -o "$OUT/$name.wav" "$@" "$scn" >"$OUT/$name.log" 2>&1
    got=$?
    if [ "$got" = "$want" ]; then
        passed=$((passed + 1))
        echo "ok      $name (exit $got)"
    else
        failed=$((failed + 1))
        echo "FAILED  $name: exit $got, expected $want"
        sed 's/^/        /' "$OUT/$name.log"
    fi
}

F="$B/fixtures"
for model in fxmodels fxcolor arpmodel lfomodel; do
    if "$B/$model" >"$OUT/$model.log" 2>&1; then
        passed=$((passed + 1))
        echo "ok      $model ($(grep -c '^ok' "$OUT/$model.log") checks)"
    else
        failed=$((failed + 1))
        echo "FAILED  $model"
        sed 's/^/        /' "$OUT/$model.log"
    fi
done
check good_sine "$F/good_sine.dylib" tests/instrument.scn 0
check mem_voice "$F/mem_voice.dylib" tests/instrument.scn 0
check missing_export "$F/missing_export.dylib" tests/instrument.scn 2
check state_overflow "$F/state_overflow.dylib" tests/instrument.scn 4
check overwrite "$F/overwrite.dylib" tests/instrument.scn 4
check globals "$F/globals.dylib" tests/instrument.scn 4
check never_ends "$F/never_ends.dylib" tests/instrument.scn 4
check loud "$F/loud.dylib" tests/instrument.scn 4
check fx_passthrough "$F/fx_passthrough.dylib" tests/effect.scn 0
check fx_passthrough_master "$F/fx_passthrough.dylib" tests/master.scn 0
check fx_master_null "$F/fx_master_null.dylib" tests/master.scn 4
check fx_master_null_fx1 "$F/fx_master_null.dylib" tests/effect.scn 0
check fx_half_out "$F/fx_half_out.dylib" tests/effect.scn 4
check fx_params_null "$F/fx_params_null.dylib" tests/effect.scn 4
check fx_pool_clamp "$F/fx_pool_clamp.dylib" tests/effect_fx2.scn 0
check fx_pool_clamp_fx1 "$F/fx_pool_clamp.dylib" tests/effect.scn 0
check fx_pool_huge "$F/fx_pool_huge.dylib" tests/effect.scn 4
check fx_pinned "$B/templates/fx.dylib" tests/fx_pinned.scn 0
check fx_lfo_note "$F/fx_level_gate.dylib" tests/fx_lfo_note.scn 0
# the engine contract (dev/docs/host.md): each fixture breaks one rule
check latch_p1 "$F/latch_p1.dylib" tests/instrument.scn 4
check no_gains "$F/no_gains.dylib" tests/instrument.scn 4
check self_filter "$F/self_filter.dylib" tests/instrument.scn 4
check self_filter_flag "$F/self_filter.dylib" tests/instrument.scn 0 --flags 4
check filter_flag_unused "$F/good_sine.dylib" tests/instrument.scn 4 --flags 4
check no_pitch "$F/no_pitch.dylib" tests/instrument.scn 4
check no_env_call "$F/no_env_call.dylib" tests/instrument.scn 4
check no_velocity "$F/no_velocity.dylib" tests/instrument.scn 4
check envelope "$F/good_sine.dylib" tests/envelope.scn 0
check arp "$F/good_sine.dylib" tests/arp.scn 0
check lfo_oneshot_poly "$F/good_sine.dylib" tests/lfo_oneshot_poly.scn 0
check lfo_oneshot_filter "$F/self_filter.dylib" tests/lfo_oneshot_filter.scn 0
check lfo_oneshot_mono "$F/good_sine.dylib" tests/lfo_oneshot_mono.scn 0
check lfo_oneshot_legato "$F/good_sine.dylib" tests/lfo_oneshot_legato.scn 0
check note_off "$F/good_sine.dylib" tests/note_off.scn 0
check arp_off "$F/good_sine.dylib" tests/arp_off.scn 0
check arp_playing "$F/good_sine.dylib" tests/arp_playing.scn 0
check arp_swing "$F/good_sine.dylib" tests/arp_swing.scn 0
check chain "$F/good_sine.dylib" tests/chain.scn 0
check chain_fx "$F/good_sine.dylib" tests/chain_fx.scn 0
check chain_fx_bad "$F/good_sine.dylib" tests/chain_fx_bad.scn 1
check fx_note_timing "$F/good_sine.dylib" tests/fx_note_timing.scn 0
check fx_chain "$F/fx_passthrough.dylib" tests/fx_chain.scn 0
check fx_source "$F/fx_passthrough.dylib" tests/fx_source.scn 0 --source "$F/good_sine.dylib"
check fx_source_missing "$F/fx_passthrough.dylib" tests/fx_source_dir.scn 1
check tape_duck "$F/fx_tape_duck.dylib" tests/tape_duck.scn 0
check tape_unmarked "$F/fx_tape_duck.dylib" tests/tape_unmarked.scn 0
check fx1_duck "$F/fx_tape_duck.dylib" tests/fx1_duck.scn 0

# the SDK templates: scenarios pass, renders match the golden hashes
for kind in synth drum fx master; do
    dir=../sdk/templates/$kind
    case $kind in synth) track=lead mask=240 ;; drum) track=kick mask=15 ;; fx) track=fx1 mask=768 ;; master) track=master mask=2048 ;; esac
    for scn in "$dir"/tests/*.scn; do
        base=$(basename "$scn" .scn)
        name="template_${kind}_$base"
        check "$name" "$B/templates/$kind.dylib" "$scn" 0 --track "$track" --trackmask "$mask"
        golden="$dir/tests/golden/$base.sha256"
        if [ ! -f "$golden" ]; then
            failed=$((failed + 1))
            echo "FAILED  $name: no golden hash $golden (npm run opz -- golden dev/sdk/templates/$kind)"
        elif [ "$(cut -d' ' -f1 "$golden")" != "$(shasum -a 256 "$OUT/$name.wav" | cut -d' ' -f1)" ]; then
            failed=$((failed + 1))
            echo "FAILED  $name: the render differs from $golden"
        else
            passed=$((passed + 1))
            echo "ok      $name golden"
        fi
    done
done

echo "opzsim self-test: $passed passed, $failed failed"
[ "$failed" = 0 ]
