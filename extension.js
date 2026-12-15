import Gio from "gi://Gio";
import GLib from "gi://GLib";
import St from "gi://St";
import Clutter from "gi://Clutter";

import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";

const BLUEZ_BUS_NAME = "org.bluez";
const BLUEZ_ROOT_PATH = "/";
const OBJECT_MANAGER_INTERFACE = "org.freedesktop.DBus.ObjectManager";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";
const ADAPTER_INTERFACE = "org.bluez.Adapter1";
const DEVICE_INTERFACE = "org.bluez.Device1";
const BATTERY_INTERFACE = "org.bluez.Battery1";

const MAX_TRANSIENT_RETRIES = 3;
const RETRY_DELAY_MS = 1500;

export function canonicalDeviceIdFromAddress(address, fallbackPath = "") {
  if (typeof address === "string" && address.trim().length > 0) {
    return `addr:${address.trim().toUpperCase()}`;
  }
  return `path:${fallbackPath}`;
}

export default class MonsterBatteryExtension extends Extension {
  enable() {
    this._enabled = true;
    this._cancellable = new Gio.Cancellable();
    this._settings = null;
    this._settingsChangedId = null;

    this._adapters = new Map();
    this._devices = new Map();
    this._selectedIds = [];
    this._retryCounts = new Map();
    this._retryTimers = new Set();

    this._signalSubscriptions = [];
    this._indicator = null;
    this._label = null;

    this._initSettings();
    this._buildIndicator();
    this._subscribeBlueZSignals();
    this._discoverManagedObjects(0);
  }

  _initSettings() {
    try {
      this._settings = this.getSettings();
      this._reloadSelectedDevices();
      this._settingsChangedId = this._settings.connect(
        "changed::selected-devices",
        () => {
          if (!this._enabled) return;
          this._reloadSelectedDevices();
          this._updateIndicator();
        },
      );
    } catch (error) {
      console.error(
        `[Monster Battery] Settings initialization failed: ${error.message}`,
      );
      this._settings = null;
      this._selectedIds = [];
    }
  }

  _reloadSelectedDevices() {
    if (!this._settings) {
      this._selectedIds = [];
      return;
    }

    const raw = this._settings.get_strv("selected-devices");
    const seen = new Set();
    const normalized = [];

    for (const entry of raw) {
      if (typeof entry !== "string" || entry.trim().length === 0) continue;
      const trimmed = entry.trim();
      const canonical = trimmed.startsWith("addr:") || trimmed.startsWith("path:")
        ? trimmed
        : trimmed.startsWith("/")
          ? `path:${trimmed}`
          : `addr:${trimmed.toUpperCase()}`;

      if (!seen.has(canonical)) {
        seen.add(canonical);
        normalized.push(canonical);
      }
    }

    this._selectedIds = normalized;
  }

  _buildIndicator() {
    this._indicator = new PanelMenu.Button(0.0, "Bluetooth Battery Monitor");
    this._label = new St.Label({
      text: "🎧 --%",
      y_align: Clutter.ActorAlign.CENTER,
      y_expand: true,
    });
    this._label.set_translation(0, 1, 0);
    this._indicator.add_child(this._label);
    this._indicator.visible = false;

    Main.panel.addToStatusArea(
      "monster-xkt08-battery",
      this._indicator,
      1,
      "right",
    );
  }

  _subscribeBlueZSignals() {
    if (!Gio.DBus.system) return;

    const addSubscription = (iface, signalName, objectPath, callback) => {
      const id = Gio.DBus.system.signal_subscribe(
        BLUEZ_BUS_NAME,
        iface,
        signalName,
        objectPath,
        null,
        Gio.DBusSignalFlags.NONE,
        callback,
      );
      if (id) {
        this._signalSubscriptions.push(id);
      }
    };

    addSubscription(
      OBJECT_MANAGER_INTERFACE,
      "InterfacesAdded",
      null,
      (_conn, _sender, _path, _iface, _signal, parameters) => {
        if (!this._enabled) return;
        const [objectPath, interfacesAndProperties] =
          parameters.deep_unpack();
        this._handleInterfacesAdded(objectPath, interfacesAndProperties);
      },
    );

    addSubscription(
      OBJECT_MANAGER_INTERFACE,
      "InterfacesRemoved",
      null,
      (_conn, _sender, _path, _iface, _signal, parameters) => {
        if (!this._enabled) return;
        const [objectPath, removedInterfaces] = parameters.deep_unpack();
        this._handleInterfacesRemoved(objectPath, removedInterfaces);
      },
    );

    addSubscription(
      PROPERTIES_INTERFACE,
      "PropertiesChanged",
      null,
      (_conn, _sender, objectPath, _iface, _signal, parameters) => {
        if (!this._enabled) return;
        const [interfaceName, changedProperties] = parameters.deep_unpack();
        this._handlePropertiesChanged(
          objectPath,
          interfaceName,
          changedProperties,
        );
      },
    );
  }

  _discoverManagedObjects(attempt) {
    if (!this._enabled || !Gio.DBus.system) return;

    Gio.DBus.system.call(
      BLUEZ_BUS_NAME,
      BLUEZ_ROOT_PATH,
      OBJECT_MANAGER_INTERFACE,
      "GetManagedObjects",
      null,
      GLib.VariantType.new("(a{oa{sa{sv}}})"),
      Gio.DBusCallFlags.NONE,
      -1,
      this._cancellable,
      (connection, result) => {
        if (!this._enabled) return;

        try {
          const reply = connection.call_finish(result);
          const [managedObjects] = reply.deep_unpack();
          this._retryCounts.delete("GetManagedObjects");
          this._applyManagedObjects(managedObjects);
        } catch (error) {
          if (error.matches && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
            return;
          }
          console.error(
            `[Monster Battery] GetManagedObjects failed: ${error.message}`,
          );
          this._scheduleRetry("GetManagedObjects", attempt, () => {
            this._discoverManagedObjects(attempt + 1);
          });
        }
      },
    );
  }

  _applyManagedObjects(managedObjects) {
    if (!managedObjects || typeof managedObjects !== "object") return;

    const seenAdapters = new Set();
    const seenDevices = new Set();

    const entries = Object.entries(managedObjects);

    // First pass: adapters
    for (const [objectPath, interfaces] of entries) {
      if (ADAPTER_INTERFACE in interfaces) {
        seenAdapters.add(objectPath);
        this._upsertAdapter(objectPath, interfaces[ADAPTER_INTERFACE]);
      }
    }

    // Second pass: devices and battery interfaces
    for (const [objectPath, interfaces] of entries) {
      if (DEVICE_INTERFACE in interfaces) {
        seenDevices.add(objectPath);
        const deviceProps = interfaces[DEVICE_INTERFACE];
        const batteryProps =
          BATTERY_INTERFACE in interfaces ? interfaces[BATTERY_INTERFACE] : null;
        this._upsertDevice(objectPath, deviceProps, batteryProps);
      }
    }

    // Third pass: standalone Battery1 child objects if any exist
    for (const [objectPath, interfaces] of entries) {
      if (!(DEVICE_INTERFACE in interfaces) && BATTERY_INTERFACE in interfaces) {
        const parentPath = this._findParentDevicePath(objectPath);
        if (parentPath && this._devices.has(parentPath)) {
          this._applyBatteryProperties(parentPath, interfaces[BATTERY_INTERFACE], true);
        }
      }
    }

    for (const existingAdapterPath of Array.from(this._adapters.keys())) {
      if (!seenAdapters.has(existingAdapterPath)) {
        this._removeAdapter(existingAdapterPath);
      }
    }

    for (const existingDevicePath of Array.from(this._devices.keys())) {
      if (!seenDevices.has(existingDevicePath)) {
        this._removeDevice(existingDevicePath);
      }
    }

    this._updateIndicator();
  }

  _findParentDevicePath(childPath) {
    for (const devicePath of this._devices.keys()) {
      if (childPath.startsWith(`${devicePath}/`)) {
        return devicePath;
      }
    }
    return null;
  }

  _upsertAdapter(objectPath, props) {
    const existing = this._adapters.get(objectPath) || {
      objectPath,
      address: "",
      name: objectPath.split("/").pop() || objectPath,
      alias: objectPath.split("/").pop() || objectPath,
      powered: false,
    };

    if ("Address" in props) {
      existing.address = String(this._unpack(props.Address) || "");
    }
    if ("Name" in props) {
      existing.name = String(this._unpack(props.Name) || existing.name);
    }
    if ("Alias" in props) {
      existing.alias = String(this._unpack(props.Alias) || existing.alias);
    }
    if ("Powered" in props) {
      existing.powered = Boolean(this._unpack(props.Powered));
    }

    this._adapters.set(objectPath, existing);
  }

  _removeAdapter(adapterPath) {
    this._adapters.delete(adapterPath);

    for (const [devicePath, device] of Array.from(this._devices.entries())) {
      if (device.adapterPath === adapterPath) {
        this._removeDevice(devicePath);
      }
    }
  }

  _upsertDevice(objectPath, deviceProps, batteryProps = null) {
    const existing = this._devices.get(objectPath) || {
      objectPath,
      address: "",
      id: canonicalDeviceIdFromAddress("", objectPath),
      name: objectPath.split("/").pop() || objectPath,
      alias: objectPath.split("/").pop() || objectPath,
      icon: "",
      adapterPath: "",
      connected: false,
      hasBattery: false,
      percentage: null,
    };

    if ("Address" in deviceProps) {
      existing.address = String(this._unpack(deviceProps.Address) || "");
      existing.id = canonicalDeviceIdFromAddress(existing.address, objectPath);
    }
    if ("Name" in deviceProps) {
      existing.name = String(this._unpack(deviceProps.Name) || existing.name);
    }
    if ("Alias" in deviceProps) {
      existing.alias = String(this._unpack(deviceProps.Alias) || existing.alias);
    }
    if ("Icon" in deviceProps) {
      existing.icon = String(this._unpack(deviceProps.Icon) || "");
    }
    if ("Adapter" in deviceProps) {
      existing.adapterPath = String(this._unpack(deviceProps.Adapter) || "");
    }
    if ("Connected" in deviceProps) {
      const nextConnected = Boolean(this._unpack(deviceProps.Connected));
      const wasConnected = existing.connected;
      existing.connected = nextConnected;

      if (!nextConnected) {
        // Clear cached battery state when disconnected so stale values are never shown.
        existing.percentage = null;
      } else if (!wasConnected && existing.hasBattery && existing.percentage === null) {
        this._readBatteryPercentage(objectPath, 0);
      }
    }

    this._devices.set(objectPath, existing);

    if (batteryProps) {
      this._applyBatteryProperties(objectPath, batteryProps, true);
    } else if (existing.connected) {
      this._readBatteryPercentage(objectPath, 0);
    }
  }

  _applyBatteryProperties(devicePath, batteryProps, hasInterface) {
    const device = this._devices.get(devicePath);
    if (!device) return;

    device.hasBattery = Boolean(hasInterface);

    if ("Percentage" in batteryProps) {
      const rawPct = this._unpack(batteryProps.Percentage);
      const numPct = Number(rawPct);
      if (Number.isFinite(numPct) && numPct >= 0 && numPct <= 100) {
        device.percentage = Math.round(numPct);
      } else {
        device.percentage = null;
      }
    } else if (!hasInterface) {
      device.percentage = null;
    }

    if (device.connected && device.hasBattery && device.percentage === null) {
      this._readBatteryPercentage(devicePath, 0);
    }
  }

  _removeDevice(devicePath) {
    const device = this._devices.get(devicePath);
    if (device) {
      device.connected = false;
      device.hasBattery = false;
      device.percentage = null;
      this._retryCounts.delete(`battery:${devicePath}`);
      this._devices.delete(devicePath);
    }
  }

  _handleInterfacesAdded(objectPath, interfacesAndProperties) {
    if (!interfacesAndProperties || typeof interfacesAndProperties !== "object") {
      return;
    }

    let touched = false;

    if (ADAPTER_INTERFACE in interfacesAndProperties) {
      this._upsertAdapter(objectPath, interfacesAndProperties[ADAPTER_INTERFACE]);
      touched = true;
    }

    if (DEVICE_INTERFACE in interfacesAndProperties) {
      const batteryProps =
        BATTERY_INTERFACE in interfacesAndProperties
          ? interfacesAndProperties[BATTERY_INTERFACE]
          : null;
      this._upsertDevice(
        objectPath,
        interfacesAndProperties[DEVICE_INTERFACE],
        batteryProps,
      );
      touched = true;
    } else if (BATTERY_INTERFACE in interfacesAndProperties) {
      const targetDevicePath = this._devices.has(objectPath)
        ? objectPath
        : this._findParentDevicePath(objectPath);
      if (targetDevicePath) {
        this._applyBatteryProperties(
          targetDevicePath,
          interfacesAndProperties[BATTERY_INTERFACE],
          true,
        );
        touched = true;
      }
    }

    if (touched) {
      this._updateIndicator();
    }
  }

  _handleInterfacesRemoved(objectPath, removedInterfaces) {
    if (!Array.isArray(removedInterfaces)) return;

    let touched = false;

    if (removedInterfaces.includes(ADAPTER_INTERFACE) && this._adapters.has(objectPath)) {
      this._removeAdapter(objectPath);
      touched = true;
    }

    if (removedInterfaces.includes(DEVICE_INTERFACE) && this._devices.has(objectPath)) {
      this._removeDevice(objectPath);
      touched = true;
    }

    if (removedInterfaces.includes(BATTERY_INTERFACE)) {
      const targetDevicePath = this._devices.has(objectPath)
        ? objectPath
        : this._findParentDevicePath(objectPath);
      const device = targetDevicePath ? this._devices.get(targetDevicePath) : null;
      if (device) {
        device.hasBattery = false;
        device.percentage = null;
        touched = true;
      }
    }

    if (touched) {
      this._updateIndicator();
    }
  }

  _handlePropertiesChanged(objectPath, interfaceName, changedProperties) {
    if (!changedProperties || typeof changedProperties !== "object") return;

    if (interfaceName === ADAPTER_INTERFACE && this._adapters.has(objectPath)) {
      this._upsertAdapter(objectPath, changedProperties);
      return;
    }

    if (interfaceName === DEVICE_INTERFACE && this._devices.has(objectPath)) {
      this._upsertDevice(objectPath, changedProperties, null);
      this._updateIndicator();
      return;
    }

    if (interfaceName === BATTERY_INTERFACE) {
      const targetDevicePath = this._devices.has(objectPath)
        ? objectPath
        : this._findParentDevicePath(objectPath);
      if (targetDevicePath && this._devices.has(targetDevicePath)) {
        this._applyBatteryProperties(targetDevicePath, changedProperties, true);
        this._updateIndicator();
      }
    }
  }

  _readBatteryPercentage(devicePath, attempt) {
    if (!this._enabled || !Gio.DBus.system) return;
    const device = this._devices.get(devicePath);
    if (!device || !device.connected) return;

    const retryKey = `battery:${devicePath}`;

    Gio.DBus.system.call(
      BLUEZ_BUS_NAME,
      devicePath,
      PROPERTIES_INTERFACE,
      "Get",
      new GLib.Variant("(ss)", [BATTERY_INTERFACE, "Percentage"]),
      GLib.VariantType.new("(v)"),
      Gio.DBusCallFlags.NONE,
      -1,
      this._cancellable,
      (connection, result) => {
        if (!this._enabled) return;

        const currentDevice = this._devices.get(devicePath);
        if (!currentDevice || !currentDevice.connected) return;

        try {
          const response = connection.call_finish(result);
          const [variant] = response.deep_unpack();
          const value = Number(this._unpack(variant));
          this._retryCounts.delete(retryKey);

          currentDevice.hasBattery = true;
          currentDevice.percentage =
            Number.isFinite(value) && value >= 0 && value <= 100
              ? Math.round(value)
              : null;
          this._updateIndicator();
        } catch (error) {
          if (error.matches && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
            return;
          }

          const message = error.message || String(error);
          if (
            message.includes("No such interface") ||
            message.includes("UnknownInterface") ||
            message.includes("does not exist")
          ) {
            currentDevice.hasBattery = false;
            currentDevice.percentage = null;
            this._retryCounts.delete(retryKey);
            this._updateIndicator();
            return;
          }

          this._scheduleRetry(retryKey, attempt, () => {
            this._readBatteryPercentage(devicePath, attempt + 1);
          });
        }
      },
    );
  }

  _scheduleRetry(key, attempt, fn) {
    if (!this._enabled) return;
    if (attempt >= MAX_TRANSIENT_RETRIES) {
      this._retryCounts.delete(key);
      return;
    }

    this._retryCounts.set(key, attempt + 1);
    const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_DELAY_MS, () => {
      this._retryTimers.delete(sourceId);
      if (this._enabled) {
        fn();
      }
      return GLib.SOURCE_REMOVE;
    });
    this._retryTimers.add(sourceId);
  }

  _getSelectedDevicesInOrder() {
    if (!this._selectedIds || this._selectedIds.length === 0) {
      return [];
    }

    const byId = new Map();
    for (const device of this._devices.values()) {
      if (!byId.has(device.id)) {
        byId.set(device.id, device);
      }
    }

    const matched = [];
    for (const id of this._selectedIds) {
      const dev = byId.get(id);
      if (dev) {
        matched.push(dev);
      }
    }
    return matched;
  }

  _shortDeviceLabel(device) {
    const rawName = (device.alias || device.name || "BT").trim();
    const firstToken = rawName.split(/\s+/)[0] || "BT";
    return firstToken.length > 8 ? `${firstToken.slice(0, 7)}…` : firstToken;
  }

  _formatDevicePart(device, includeName) {
    if (!device.connected) {
      return includeName ? `${this._shortDeviceLabel(device)} --%` : "--%";
    }
    const pctText =
      device.hasBattery && typeof device.percentage === "number"
        ? `${device.percentage}%`
        : "--%";
    return includeName ? `${this._shortDeviceLabel(device)} ${pctText}` : pctText;
  }

  _updateIndicator() {
    if (!this._enabled || !this._indicator || !this._label) return;

    const selected = this._getSelectedDevicesInOrder();
    const active = selected.filter((d) => d.connected);

    if (active.length === 0) {
      this._indicator.visible = false;
      return;
    }

    const includeName = active.length > 1;
    const parts = active.map((d) => this._formatDevicePart(d, includeName));
    this._label.set_text(`🎧 ${parts.join(" · ")}`);
    this._indicator.visible = true;
  }

  _unpack(value) {
    return value instanceof GLib.Variant ? value.deep_unpack() : value;
  }

  disable() {
    this._enabled = false;

    if (this._cancellable) {
      this._cancellable.cancel();
      this._cancellable = null;
    }

    for (const timerId of this._retryTimers) {
      GLib.source_remove(timerId);
    }
    this._retryTimers.clear();
    this._retryCounts.clear();

    if (this._settings && this._settingsChangedId) {
      this._settings.disconnect(this._settingsChangedId);
      this._settingsChangedId = null;
    }
    this._settings = null;

    if (Gio.DBus.system && this._signalSubscriptions.length > 0) {
      for (const id of this._signalSubscriptions) {
        Gio.DBus.system.signal_unsubscribe(id);
      }
    }
    this._signalSubscriptions = [];

    this._adapters.clear();
    this._devices.clear();
    this._selectedIds = [];

    if (this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }
    this._label = null;
  }
}
