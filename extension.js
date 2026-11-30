import Gio from "gi://Gio";
import GLib from "gi://GLib";
import St from "gi://St";
import Clutter from "gi://Clutter";

import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";

const DEVICE_PATH = "/org/bluez/hci0/dev_41_42_D9_17_B6_49";

const BATTERY_INTERFACE = "org.bluez.Battery1";
const DEVICE_INTERFACE = "org.bluez.Device1";
const PROPERTIES_INTERFACE = "org.freedesktop.DBus.Properties";

export default class MonsterBatteryExtension extends Extension {
  enable() {
    this._connected = false;
    this._percentage = null;

    this._indicator = new PanelMenu.Button(0.0, "Monster XKT08 Battery");

    this._label = new St.Label({
      text: "🎧 --%",
      y_align: Clutter.ActorAlign.CENTER,
      y_expand: true,
    });

    this._indicator.add_child(this._label);
    this._label.set_translation(0, 1, 0);
    this._indicator.visible = false;

    Main.panel.addToStatusArea(
      "monster-xkt08-battery",
      this._indicator,
      1,
      "right",
    );

    this._subscribeSignals();

    this._readProperty(DEVICE_INTERFACE, "Connected");
  }

  _subscribeSignals() {
    this._signalId = Gio.DBus.system.signal_subscribe(
      "org.bluez",
      PROPERTIES_INTERFACE,
      "PropertiesChanged",
      DEVICE_PATH,
      null,
      Gio.DBusSignalFlags.NONE,
      (connection, sender, path, iface, signal, parameters) => {
        const [interfaceName, changedProperties] = parameters.deep_unpack();

        if (interfaceName === DEVICE_INTERFACE) {
          if ("Connected" in changedProperties) {
            this._connected = Boolean(
              this._unpack(changedProperties.Connected),
            );

            
            if (this._connected) {
              this._readProperty(BATTERY_INTERFACE, "Percentage");
            }
            this._updateIndicator();
          }
        }

        if (interfaceName === BATTERY_INTERFACE) {
          if ("Percentage" in changedProperties) {
            this._percentage = Number(
              this._unpack(changedProperties.Percentage),
            );

            this._updateIndicator();
          }
        }
      },
    );
  }

  _readProperty(interfaceName, propertyName) {
    Gio.DBus.system.call(
      "org.bluez",
      DEVICE_PATH,
      PROPERTIES_INTERFACE,
      "Get",
      new GLib.Variant("(ss)", [interfaceName, propertyName]),
      null,
      Gio.DBusCallFlags.NONE,
      -1,
      null,
      (connection, result) => {
        try {
          const response = connection.call_finish(result);
          const value = this._unpack(response.deep_unpack()[0]);

          if (propertyName === "Connected") {
            this._connected = Boolean(value);

            if (this._connected) {
              this._readProperty(BATTERY_INTERFACE, "Percentage");
            }
          }

          this._updateIndicator();
        } catch (error) {
          console.error(`[Monster Battery] ${propertyName}: ${error.message}`);
        }
      },
    );
  }

  _unpack(value) {
    return value instanceof GLib.Variant ? value.deep_unpack() : value;
  }

  _updateIndicator() {
    if (!this._indicator) return;

    this._indicator.visible = this._connected;

    if (!this._connected) return;

    const percentage = this._percentage ?? "--";

    this._label.set_text(`🎧 ${percentage}%`);
  }

  disable() {
    if (this._signalId) {
      Gio.DBus.system.signal_unsubscribe(this._signalId);
      this._signalId = null;
    }

    this._indicator?.destroy();

    this._indicator = null;
    this._label = null;
  }
}
