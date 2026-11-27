/** Web Bluetooth: pick the OP-Z (Bluetooth LE MIDI) and turn it into an `@zoon/core` Transport. */

import { BLE_MIDI_CHARACTERISTIC, BLE_MIDI_DEFAULT_PACKET, BLE_MIDI_SERVICE, BleMidiTransport } from "@zoon/core";
import type { DeviceLink } from "./link.ts";

/** The OP-Z's radio (nRF52832) takes an ATT MTU of at most 247: 244-byte writes. */
const MAX_PACKET = 244;

const NOT_ACCEPTED =
  "The OP-Z did not accept the connection. Press its Bluetooth button (the light flashes blue), disconnect it from " +
  "other apps, then try again.";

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
export async function openBluetooth(device: BluetoothDevice): Promise<DeviceLink> {
  const gatt = device.gatt;
  if (!gatt) throw new Error(NOT_ACCEPTED);
  let io: BluetoothRemoteGATTCharacteristic;
  try {
    const server = await gatt.connect();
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
  // Not in every browser yet (Chromium is adding it): the write size the negotiated MTU allows.
  const reported = (io as { maxWriteWithoutResponseSize?: number }).maxWriteWithoutResponseSize;
  const maxPacket =
    withoutResponse && typeof reported === "number" && Number.isFinite(reported)
      ? Math.max(BLE_MIDI_DEFAULT_PACKET, Math.min(MAX_PACKET, Math.floor(reported)))
      : BLE_MIDI_DEFAULT_PACKET;

  const lostListeners: Array<() => void> = [];
  let closed = false;
  const lost = () => {
    if (closed) return;
    closed = true;
    transport.close();
    for (const l of lostListeners.splice(0)) l();
  };
  const transport = new BleMidiTransport({
    maxPacket,
    write: (packet) => {
      const value = packet as Uint8Array<ArrayBuffer>;
      return withoutResponse ? io.writeValueWithoutResponse(value) : io.writeValueWithResponse(value);
    },
    onError: () => {
      lost();
      gatt.disconnect();
    },
  });
  const onValue = () => {
    const value = io.value;
    if (value) transport.feed(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  };
  io.addEventListener("characteristicvaluechanged", onValue);
  device.addEventListener("gattserverdisconnected", lost);
  try {
    // BLE-MIDI: the central reads the characteristic once (empty), then subscribes.
    await io.readValue().catch(() => undefined);
    await io.startNotifications();
  } catch {
    closed = true;
    io.removeEventListener("characteristicvaluechanged", onValue);
    device.removeEventListener("gattserverdisconnected", lost);
    transport.close();
    gatt.disconnect();
    throw new Error(NOT_ACCEPTED);
  }

  return {
    transport,
    name: device.name ?? "OP-Z",
    onLost: (listener) => lostListeners.push(listener),
    close() {
      closed = true;
      io.removeEventListener("characteristicvaluechanged", onValue);
      device.removeEventListener("gattserverdisconnected", lost);
      transport.close();
      gatt.disconnect();
    },
  };
}
