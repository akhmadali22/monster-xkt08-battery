import Adw from "gi://Adw";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk";

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const BLUEZ_BUS_NAME = "org.bluez";
const BLUEZ_ROOT_PATH = "/";
const OBJECT_MANAGER_INTERFACE = "org.freedesktop.DBus.ObjectManager";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";
const DEVICE_INTERFACE = "org.bluez.Device1";
const BATTERY_INTERFACE = "org.bluez.Battery1";

function canonicalDeviceId(address, objectPath) {
  if (typeof address === "string" && address.trim().length > 0) {
    return `addr:${address.trim().toUpperCase()}`;
  }
  return `path:${objectPath}`;
}

function unpack(value) {
  return value instanceof GLib.Variant ? value.deep_unpack() : value;
}

export default class MonsterBatteryPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    const cancellable = new Gio.Cancellable();
    let closed = false;
    const signalIds = [];

    const page = new Adw.PreferencesPage({
      title: "Bluetooth Devices",
      icon_name: "bluetooth-active-symbolic",
    });

    const group = new Adw.PreferencesGroup({
      title: "Monitored Devices",
      description:
        "Select Bluetooth devices to show in the top panel. Only devices reporting battery data can display a percentage.",
    });

    const statusRow = new Adw.ActionRow({
      title: "Discovering Bluetooth devices…",
      subtitle: "Querying BlueZ via D-Bus",
    });
    group.add(statusRow);

    page.add(group);
    window.add(page);

    const discovered = new Map();

    const getSelectedSet = () => {
      const raw = settings.get_strv("selected-devices");
      const set = new Set();
      for (const item of raw) {
        if (typeof item === "string" && item.trim().length > 0) {
          set.add(item.trim());
        }
      }
      return set;
    };

    const setDeviceSelected = (id, enabled) => {
      const current = settings.get_strv("selected-devices");
      const next = [];
      const seen = new Set();

      for (const item of current) {
        if (typeof item !== "string" || item.trim().length === 0) continue;
        const val = item.trim();
        if (val === id && !enabled) continue;
        if (!seen.has(val)) {
          seen.add(val);
          next.push(val);
        }
      }

      if (enabled && !seen.has(id)) {
        next.push(id);
      }

      settings.set_strv("selected-devices", next);
    };

    const deviceRows = [];

    const rebuildDeviceRows = () => {
      for (const row of deviceRows) {
        group.remove(row);
      }
      deviceRows.length = 0;

      const selectedSet = getSelectedSet();
      const devices = Array.from(discovered.values()).sort((a, b) =>
        a.label.localeCompare(b.label),
      );

      if (devices.length === 0) {
        statusRow.set_title("No Bluetooth devices found");
        statusRow.set_subtitle(
          "Pair or connect a Bluetooth device in system settings and reopen or wait for discovery.",
        );
        statusRow.visible = true;
        return;
      }

      statusRow.visible = false;

      for (const dev of devices) {
        const stateBits = [];
        stateBits.push(dev.connected ? "Connected" : "Disconnected");
        if (dev.connected && dev.hasBattery && typeof dev.percentage === "number") {
          stateBits.push(`Battery: ${dev.percentage}%`);
        } else if (dev.hasBattery) {
          stateBits.push("Battery interface available");
        } else {
          stateBits.push("No battery reported");
        }

        const row = new Adw.SwitchRow({
          title: dev.label,
          subtitle: stateBits.join(" · "),
          active: selectedSet.has(dev.id),
        });

        row.connect("notify::active", (widget) => {
          if (closed) return;
          setDeviceSelected(dev.id, widget.get_active());
        });

        group.add(row);
        deviceRows.push(row);
      }
    };

    const upsertFromInterfaces = (objectPath, interfaces) => {
      if (!interfaces || typeof interfaces !== "object") return;

      if (DEVICE_INTERFACE in interfaces) {
        const props = interfaces[DEVICE_INTERFACE];
        const address =
          "Address" in props ? String(unpack(props.Address) || "") : "";
        const id = canonicalDeviceId(address, objectPath);
        const existing = discovered.get(objectPath) || {
          objectPath,
          id,
          label: objectPath.split("/").pop() || "Bluetooth Device",
          connected: false,
          hasBattery: false,
          percentage: null,
        };

        existing.id = id;
        const alias = "Alias" in props ? String(unpack(props.Alias) || "") : "";
        const name = "Name" in props ? String(unpack(props.Name) || "") : "";
        existing.label = (alias || name || existing.label).trim();

        if ("Connected" in props) {
          existing.connected = Boolean(unpack(props.Connected));
          if (!existing.connected) {
            existing.percentage = null;
          }
        }

        discovered.set(objectPath, existing);
      }

      if (BATTERY_INTERFACE in interfaces) {
        const targetPath = discovered.has(objectPath)
          ? objectPath
          : Array.from(discovered.keys()).find((p) =>
              objectPath.startsWith(`${p}/`),
            );
        if (targetPath && discovered.has(targetPath)) {
          const dev = discovered.get(targetPath);
          const bProps = interfaces[BATTERY_INTERFACE];
          dev.hasBattery = true;
          if ("Percentage" in bProps && dev.connected) {
            const pct = Number(unpack(bProps.Percentage));
            dev.percentage =
              Number.isFinite(pct) && pct >= 0 && pct <= 100
                ? Math.round(pct)
                : null;
          }
        }
      }
    };

    if (Gio.DBus.system) {
      const subAdded = Gio.DBus.system.signal_subscribe(
        BLUEZ_BUS_NAME,
        OBJECT_MANAGER_INTERFACE,
        "InterfacesAdded",
        null,
        null,
        Gio.DBusSignalFlags.NONE,
        (_conn, _sender, _path, _iface, _signal, params) => {
          if (closed) return;
          const [objectPath, ifaces] = params.deep_unpack();
          upsertFromInterfaces(objectPath, ifaces);
          rebuildDeviceRows();
        },
      );
      if (subAdded) signalIds.push(subAdded);

      const subRemoved = Gio.DBus.system.signal_subscribe(
        BLUEZ_BUS_NAME,
        OBJECT_MANAGER_INTERFACE,
        "InterfacesRemoved",
        null,
        null,
        Gio.DBusSignalFlags.NONE,
        (_conn, _sender, _path, _iface, _signal, params) => {
          if (closed) return;
          const [objectPath, removedIfaces] = params.deep_unpack();
          if (Array.isArray(removedIfaces) && removedIfaces.includes(DEVICE_INTERFACE)) {
            discovered.delete(objectPath);
            rebuildDeviceRows();
          } else if (Array.isArray(removedIfaces) && removedIfaces.includes(BATTERY_INTERFACE)) {
            const dev = discovered.get(objectPath);
            if (dev) {
              dev.hasBattery = false;
              dev.percentage = null;
              rebuildDeviceRows();
            }
          }
        },
      );
      if (subRemoved) signalIds.push(subRemoved);

      const subProps = Gio.DBus.system.signal_subscribe(
        BLUEZ_BUS_NAME,
        PROPERTIES_INTERFACE,
        "PropertiesChanged",
        null,
        null,
        Gio.DBusSignalFlags.NONE,
        (_conn, _sender, objectPath, _iface, _signal, params) => {
          if (closed) return;
          const [ifaceName, changed] = params.deep_unpack();
          if (ifaceName === DEVICE_INTERFACE || ifaceName === BATTERY_INTERFACE) {
            upsertFromInterfaces(objectPath, { [ifaceName]: changed });
            rebuildDeviceRows();
          }
        },
      );
      if (subProps) signalIds.push(subProps);

      Gio.DBus.system.call(
        BLUEZ_BUS_NAME,
        BLUEZ_ROOT_PATH,
        OBJECT_MANAGER_INTERFACE,
        "GetManagedObjects",
        null,
        GLib.VariantType.new("(a{oa{sa{sv}}})"),
        Gio.DBusCallFlags.NONE,
        -1,
        cancellable,
        (connection, result) => {
          if (closed) return;
          try {
            const reply = connection.call_finish(result);
            const [managedObjects] = reply.deep_unpack();
            discovered.clear();
            for (const [objPath, ifaces] of Object.entries(managedObjects)) {
              if (DEVICE_INTERFACE in ifaces) {
                upsertFromInterfaces(objPath, ifaces);
              }
            }
            for (const [objPath, ifaces] of Object.entries(managedObjects)) {
              if (!(DEVICE_INTERFACE in ifaces) && BATTERY_INTERFACE in ifaces) {
                upsertFromInterfaces(objPath, ifaces);
              }
            }
            rebuildDeviceRows();
          } catch (error) {
            if (
              error.matches &&
              error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)
            ) {
              return;
            }
            statusRow.set_title("Unable to query Bluetooth devices");
            statusRow.set_subtitle(error.message || "D-Bus query failed");
          }
        },
      );
    } else {
      statusRow.set_title("System D-Bus unavailable");
      statusRow.set_subtitle("Cannot query BlueZ devices without system D-Bus.");
    }

    const settingsSignalId = settings.connect("changed::selected-devices", () => {
      if (!closed) {
        rebuildDeviceRows();
      }
    });

    window.connect("close-request", () => {
      closed = true;
      cancellable.cancel();
      if (Gio.DBus.system) {
        for (const id of signalIds) {
          Gio.DBus.system.signal_unsubscribe(id);
        }
      }
      signalIds.length = 0;
      settings.disconnect(settingsSignalId);
      return Gtk.EVENT_PROPAGATE;
    });
  }
}
