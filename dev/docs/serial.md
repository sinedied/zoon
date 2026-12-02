# The `$66` serial channel and the CPU profiler

TE's internal command protocol between the OP-Z's chips also runs over MIDI, inside SysEx `$66`. This page maps it
from the 1.2.45 device code and TE's Android app 1.3.3 (labels: [README](README.md#evidence-labels)) and answers one
question: can zoon read the OP-Z's CPU profile? **No, not on stock 1.2.45** ([below](#the-profiler)).

**zoon never sends `$66`.** It is not on any whitelist: one of its message types reboots the OP-Z into update mode
and two others write the audio codec's registers. Everything here comes from reading code, nothing from a device.

## Transport

`F0 00 20 76 01 66 <pack7(frame)> F7`, up to 4 KB packed [code app `CommMidi::Send`]. The OS hands SysEx from USB and
from Bluetooth to the same handler [code `0x801308d4`], so `$66` reaches it either way [inferred]; replies go to the
MIDI source that spoke last [code app `g_lastTeSerialMidiSource`].

The frame is TE's serial framing, as on the wire between the chips [code app `SerialMessageHandler`]:

| Byte | Content |
|---|---|
| `C0` | start of frame |
| header | sender in the high nibble, receiver in the low nibble (endpoint 1 = the Blackfin, the OS; TE's app is 6) |
| type | the message type ([below](#message-types)) |
| CRC | 8-bit table CRC over header, type, counter, length and data, seeded with 1; checked only once CRC is on |
| counter | message count, one more per message, when CRC is on |
| length | `u16` big-endian, data bytes (≤ 512) |
| data | the payload |

Every byte after `C0` that is `C0` or `7D` is sent as `7D` then the byte XOR `20`. CRC starts off and is switched by
type `0x26` (or armed by the first frame that carries one) [code app `armCRC`, `enableCRC`]. A frame for another
receiver is ignored.

## Message types

What the OS's command handler does with each type [code `FUN_8012f9e4`; app `CommandHandler::HandleMessage` has the
same switch minus `0x11` and `0x93`–`0x96`]. Anything else is logged as "unhandled message".

| Type | Reply | What the OP-Z does | Risk |
|---|---|---|---|
| `0x00` ping | `0x01`, same payload | echoes | none |
| `0x04`, `0x0D` | – | writes the text to the OS log (log, error) | none |
| `0x0B` greeting | `0x0C`, payload `07` (accepted) | completes the handshake of the MIDI command handler (it resets that handler's state when greeted again) | low |
| `0x0C` greeting reply | – | `07` = accepted, else logs "Greeting not accepted" | low |
| `0x11` profile control | – | payload `0x77` on, `0x79` off: sets the profiler's flag and reply target ([below](#the-profiler)) | none on 1.2.45 |
| `0x26` CRC | – | payload `01` turns CRC on, else off | breaks the channel if mismatched |
| **`0x29` DFU** | – | logs "got request to enter DFU mode" and sets the restart flags `0x81003e80/81` that the text commands' handler (`0x80040924`, `restart-into-bootloader`) sets and `main_task` acts on | **restarts into update mode** |
| `0x93` unlock | – | payload ≠ 0 enables `0x94`/`0x96` | gate for the next two |
| **`0x94` codec write** | `0x95`, status | payload `04, u16 register, u16 value`: writes the audio codec's register over I2C (device `0x1a`) [code `0x80023540`, "CODEC register write failed"] | **can mute or break audio until restart** |
| `0x96` codec read | `0x97`, `04, register, value` | reads a codec register [code `0x8002360c`] | none, but needs `0x93` |

TE's app also names power-mode, factory-mode and metadata messages (`TeSerial`: `SER_MSG_ENABLE_FACTORY_MODE_REQUEST`
9, `SER_MSG_READ_METADATA_REQUEST` 7, power-mode acknowledges 16–24) [code app]. They belong to the links with the
keyboard chip (PSoC) and the radio; the OS's MIDI command handler has no case for them [code `FUN_8012f9e4`].

## The profiler

TE built a sampling CPU profiler into the OS: engines write the number of the code region they are in
(`currentProfilerIndex`, e.g. `Lead::render` sets 14) [code app], type `0x11` switches profile data on for a serial
endpoint, and `TeSerial` names `SER_MSG_PROFILE_DATA` (16) and `SER_MSG_CONTROL_PROFILE_DATA` (17, enable 119)
[code app]. In the release builds the part that samples and sends is gone:

- 1.2.45: `0x11` writes the enable flag `0x81059750` and the reply target `0x81059754` [code `FUN_801008f8`]; **no
  code reads either** (Ghidra finds only that write) [code].
- TE's app: `enable_profile_data` sets `profile_data_enabled` and `g_profiler_message_handler`; nothing reads them
  either [code app].

So switching it on changes nothing and no `0x10` profile message ever comes.

## Proposal: `opz profile`

**No-go on stock firmware.** There is nothing to read, and the channel's other types are the kind zoon's hard rules
exist for. Instead:

- `opz cycles` (the engine's Blackfin build in the simulator, against [cpu.md](cpu.md)'s budget) stays the way to
  size an engine before it runs.
- On the device, the verbose log's `cpu overload: kill notes` lines (`opz log --verbose`, debug mode) show when the
  OS starts dropping notes.
- [idea] A custom firmware could bring the profiler back: a timer interrupt sampling the region marker and the
  running plug, sent as `0x10` to the endpoint `0x11` registered. That is CFW work ([firmware.md](firmware.md)),
  and would make `opz profile` worth a whitelist entry (`0x11` on/off only) then.
