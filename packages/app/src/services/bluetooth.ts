/** Web Bluetooth: pick the OP-Z (Bluetooth LE MIDI) and turn it into an `@zoon/core` Transport. */

import { BLE_MIDI_CHARACTERISTIC, BLE_MIDI_SERVICE, BleMidiChannelParser, BleMidiTransport } from "@zoon/core";
import type { DeviceLink } from "./link.ts";

const NOT_ACCEPTED =
  "The OP-Z did not accept the connection. Press its Bluetooth button (the light flashes blue), disconnect it from " +
  "other apps, then try again.";

/** Chrome 160+: the write size the negotiated ATT MTU allows, on the GATT server, with a change event. */
interface MtuAwareServer {
  maxWriteWithoutResponseSize?: number;
  addEventListener?(type: "maxwritewithoutresponsesizechanged", listener: () => void): void;
  removeEventListener?(type: "maxwritewithoutresponsesizechanged", listener: () => void): void;
}

/** The browser's Bluetooth chooser, showing the OP-Z: the device picked, or null if the chooser was cancelled. */
export async function requestOpz(): Promise<BluetoothDevice | null> {
  try {
    return await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_MIDI_SERVICE] }, { namePrefix: "OP-Z" }],
      optionalServices: [BLE_MIDI_SERVICE],
    });
  } catch (e) {
    const { name, message } = e as DOMException;
    if (name === "NotFoundError" && /cancel/i.test(message)) return null;
    if (name === "NotFoundError") {
      throw new Error("Bluetooth is off or missing on this device. Turn it on, then try again.");
    }
    if (name === "SecurityError" || name === "NotAllowedError") {
      throw new Error(
        "Bluetooth access was refused. Allow Bluetooth for this site in the browser's site settings, then try again.",
      );
    }
    throw new Error(`This browser could not open Bluetooth (${message}).`);
  }
}

/** Connect to the device's MIDI characteristic. */
export async function openBluetooth(
  device: BluetoothDevice,
  options: { log?: (line: string) => void } = {},
): Promise<DeviceLink> {
  const log = options.log ?? (() => {});
  const gatt = device.gatt;
  if (!gatt) throw new Error(NOT_ACCEPTED);
  let io: BluetoothRemoteGATTCharacteristic;
  let server: BluetoothRemoteGATTServer & MtuAwareServer;
  try {
    server = await gatt.connect();
    const service = await server.getPrimaryService(BLE_MIDI_SERVICE);
    io = await service.getCharacteristic(BLE_MIDI_CHARACTERISTIC);
  } catch (e) {
    gatt.disconnect();
    if ((e as DOMException).name === "NotFoundError") {
      throw new Error(`${device.name ?? "That device"} has no Bluetooth MIDI. Pick the OP-Z in the list.`);
    }
    throw new Error(NOT_ACCEPTED);
  }

  const withoutResponse = io.properties.writeWithoutResponse;
  const lostListeners: Array<() => void> = [];
  let closed = false;
  const lost = () => {
    if (closed) return;
    closed = true;
    transport.close();
    for (const l of lostListeners.splice(0)) l();
  };
  const transport = new BleMidiTransport({
    write: (packet) => {
      const value = packet as Uint8Array<ArrayBuffer>;
      return withoutResponse ? io.writeValueWithoutResponse(value) : io.writeValueWithResponse(value);
    },
    onError: () => {
      lost();
      gatt.disconnect();
    },
    onPacketSize: (size) => log(`bluetooth: ${size}-byte packets`),
  });
  const onMtu = () => {
    const size = server.maxWriteWithoutResponseSize;
    if (typeof size === "number") transport.setMaxPacket(size);
  };
  const channel = new BleMidiChannelParser();
  const midiListeners: Array<(message: Uint8Array) => void> = [];
  const onValue = () => {
    const value = io.value;
    if (!value) return;
    const packet = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    transport.feed(packet);
    if (midiListeners.length) for (const m of channel.feed(packet)) for (const l of midiListeners) l(m);
  };
  const detach = () => {
    io.removeEventListener("characteristicvaluechanged", onValue);
    device.removeEventListener("gattserverdisconnected", lost);
    server.removeEventListener?.("maxwritewithoutresponsesizechanged", onMtu);
  };
  device.addEventListener("gattserverdisconnected", lost);
  server.addEventListener?.("maxwritewithoutresponsesizechanged", onMtu);
  onMtu();
  try {
    // BLE-MIDI: the central reads the characteristic once (empty), then subscribes. The read stays out of feed():
    // a long read can be larger than the MTU, which would oversize the writes.
    await io.readValue().catch(() => undefined);
    io.addEventListener("characteristicvaluechanged", onValue);
    await io.startNotifications();
  } catch {
    closed = true;
    detach();
    transport.close();
    gatt.disconnect();
    throw new Error(NOT_ACCEPTED);
  }

  return {
    transport,
    name: device.name ?? "OP-Z",
    onLost: (listener) => lostListeners.push(listener),
    onMidi: (listener) => midiListeners.push(listener),
    close() {
      closed = true;
      detach();
      transport.close();
      gatt.disconnect();
    },
  };
}
