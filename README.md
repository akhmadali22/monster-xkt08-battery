# GNOME Bluetooth Battery Indicator

A GNOME Shell extension for GJS that discovers Bluetooth devices dynamically via BlueZ over the system D-Bus and displays battery levels for selected connected devices in the GNOME top panel.

The project evolved from a single-device prototype (initially tested with a **Monster Airmars XKT08** headset/earbuds on Ubuntu 24.04.5 LTS, GNOME Shell 46.0, Wayland, and BlueZ) into a multi-device extension with dynamic discovery, GSettings persistence, and a Preferences window.

> **Project status:** Dynamic discovery, GSettings persistence, `Adw` preferences, lifecycle cleanup, and multi-device panel formatting have been implemented. Live verification has been performed on GNOME Shell 46.0 and BlueZ 5.72; some interactive scenarios (such as live `Monster Airmars XKT08` connection while running, pairing/removal, and physical adapter hot-plug/unplug) remain to be tested or are limited by available hardware.

## Features

-   Dynamically discovers Bluetooth adapters (`org.bluez.Adapter1`), devices (`org.bluez.Device1`), and battery interfaces (`org.bluez.Battery1`) via `org.freedesktop.DBus.ObjectManager.GetManagedObjects` plus `InterfacesAdded`, `InterfacesRemoved`, and `PropertiesChanged` signals.
-   Supports selecting one or more discovered devices in Preferences and persisting selections with GSettings (`org.gnome.shell.extensions.monster-xkt08-battery`).
-   Displays a compact panel indicator in the right status area (for example `🎧 100%` for one active device, or `🎧 AB4088 100% · ...` when multiple selected devices are connected).
-   Clears cached battery percentages on disconnection or interface/device removal so stale battery values are not displayed as current.
-   Uses event-driven D-Bus updates with `Gio.Cancellable`, signal unsubscription, and bounded retries rather than aggressive polling.

## Supported Architecture

-   **GNOME Shell / GJS (`extension.js`):** Subscribes to BlueZ `ObjectManager` and `Properties` signals on the system bus, maintains in-memory adapter and device models keyed by BlueZ object path and canonical device IDs, reads `org.bluez.Battery1.Percentage` when needed, and updates the top-panel `PanelMenu.Button` indicator.
-   **Preferences (`prefs.js`):** Implements `ExtensionPreferences` using `Adw.PreferencesWindow`, `Adw.PreferencesPage`, `Adw.PreferencesGroup`, `Adw.ActionRow`, and `Adw.SwitchRow` to list discovered devices, show connection and battery status, and toggle monitored devices.
-   **Settings Schema (`schemas/org.gnome.shell.extensions.monster-xkt08-battery.gschema.xml`):** Defines the `selected-devices` (`as`) setting, compiled into `schemas/gschemas.compiled`.

## Dependencies

-   GNOME Shell `46` and GJS (`gi://Gio`, `gi://GLib`, `gi://St`, `gi://Clutter`, `gi://Adw`, `gi://Gtk`).
-   `BlueZ` running and accessible on the system D-Bus (`org.bluez`).
-   `glib-compile-schemas` (from GLib / GIO development or runtime tools) when compiling or updating the GSettings schema.
-   No separate background daemon or external runtime package is required.

## Easy Installation (Recommended)

This method is intended for users who are not familiar with manually installing GNOME Shell extensions.

### 1. Download the extension

1. Open the [project repository](https://github.com/akhmadali22/monster-xkt08-battery).
2. Click **Code** and choose **Download ZIP**.
3. Extract the downloaded ZIP file.

### 2. Open a terminal in the extracted folder

Open the extracted project folder. Make sure you can see files such as `metadata.json`, `extension.js`, and the `schemas` folder.

Right-click an empty area inside that folder and choose **Open in Terminal**. The exact wording may differ depending on your file manager.

### 3. Install the extension

Copy and paste these commands into the terminal:

```bash
DEST="$HOME/.local/share/gnome-shell/extensions/monster-xkt08-battery@local"
mkdir -p "$DEST"
cp -r ./* "$DEST"/
glib-compile-schemas "$DEST/schemas"
```

**Important:** Run the commands from inside the extracted project folder, the folder that contains `metadata.json`. Do not run them from the ZIP file or from a different directory.

### 4. Restart your GNOME session

Log out of Ubuntu and log back in. This allows GNOME Shell to detect the newly installed extension. Your open applications will be closed, so save your work first.

### 5. Enable the extension

Open the **Extensions** application, find **Monster XKT08 Battery Indicator**, and switch it on.

Alternatively, enable it from the terminal:

```bash
gnome-extensions enable monster-xkt08-battery@local
```

### 6. Choose which Bluetooth devices to monitor

Open the extension preferences:

```bash
gnome-extensions prefs monster-xkt08-battery@local
```

Under **Monitored Devices**, turn on the switch for each Bluetooth device whose battery level you want to display.

The indicator appears in the GNOME top panel when a selected device is connected and BlueZ reports its battery percentage.

## Update the Extension

To install a newer version:

1. Download the latest ZIP from the [project repository](https://github.com/akhmadali22/monster-xkt08-battery) and extract it.
2. Open a terminal in the extracted folder containing `metadata.json`.
3. Run the same installation commands from step 3 above.
4. Log out and log back in if GNOME Shell does not reload the updated extension.

Your selected-device preferences are stored in GSettings and should normally remain intact when the extension files are replaced.

## Uninstall the Extension

Run these commands in a terminal:

```bash
gnome-extensions disable monster-xkt08-battery@local
rm -rf ~/.local/share/gnome-shell/extensions/monster-xkt08-battery@local
```

Then log out and log back in if the extension indicator remains visible.

## Manual Installation (Advanced)

If you prefer to install or update the extension manually:

1. Copy the extension files into `~/.local/share/gnome-shell/extensions/monster-xkt08-battery@local`:
    - `extension.js`
    - `prefs.js`
    - `metadata.json`
    - `README.md`
    - The `schemas/` directory, including `org.gnome.shell.extensions.monster-xkt08-battery.gschema.xml`
2. Compile the GSettings schema:

    ```bash
    glib-compile-schemas ~/.local/share/gnome-shell/extensions/monster-xkt08-battery@local/schemas
    ```

3. Verify that `metadata.json` contains the expected UUID, GNOME Shell version, and settings schema:
    - `"uuid": "monster-xkt08-battery@local"`
    - `"shell-version": ["46"]`
    - `"settings-schema": "org.gnome.shell.extensions.monster-xkt08-battery"`
4. Enable and inspect the extension:

    ```bash
    gnome-extensions enable monster-xkt08-battery@local
    gnome-extensions info monster-xkt08-battery@local
    ```

5. Open Preferences:

    ```bash
    gnome-extensions prefs monster-xkt08-battery@local
    ```

On GNOME Shell running on Wayland, logging out and logging back in may be required after installing or updating files.

## Device Discovery Explanation

-   At startup (and after bounded retries if a transient D-Bus error occurs), the extension calls `GetManagedObjects` on `org.bluez` at object path `/` (`BLUEZ_ROOT_PATH`).
-   It inspects returned objects for `org.bluez.Adapter1`, `org.bluez.Device1`, and `org.bluez.Battery1` (either on the device path itself or on a child path under the device path).
-   Ongoing changes are tracked event-driven via `InterfacesAdded`, `InterfacesRemoved`, and `PropertiesChanged` without polling loops.
-   Devices are matched to saved selections using canonical identifiers (`addr:<MAC>` when `Address` is present, falling back to `path:<object_path>`) so selection does not depend on a hardcoded object path in code.

## Battery Capability Limitations

-   The extension only displays battery percentages reported by BlueZ (`org.bluez.Battery1.Percentage`). It does not fabricate, estimate, or interpolate battery levels.
-   Many Bluetooth devices do not expose `org.bluez.Battery1` at all, or only expose it while connected and after service resolution completes.
-   When a device disconnects or `org.bluez.Battery1` is removed, cached percentage values are cleared (`null`) rather than kept as current readings.
-   Separate left/right earbud or charging-case percentages are not split out unless BlueZ exposes them separately; only standard `Battery1.Percentage` values are read.

## Device Selection Instructions

1.  Open extension preferences via `gnome-extensions prefs monster-xkt08-battery@local` or the Extensions app.
2.  Review the discovered devices under **Monitored Devices**, which show each device's alias/name and current connection/battery state.
3.  Toggle the switch next to one or more devices to add or remove them from monitoring.
4.  Selections are saved immediately to GSettings (`selected-devices`) and restored across extension disable/enable cycles and GNOME Shell restarts.
5.  If a selected device is currently disconnected or temporarily absent from BlueZ, its selection remains stored in GSettings and the panel indicator shows only connected selected devices.

## Troubleshooting

-   **Indicator does not appear:** Verify the extension is enabled (`gnome-extensions info monster-xkt08-battery@local`), at least one selected device is currently **Connected**, and check Shell logs with `journalctl -b _COMM=gnome-shell --no-pager`.
-   **Preferences fail to open or settings do not save:** Confirm `schemas/gschemas.compiled` exists and matches `schemas/org.gnome.shell.extensions.monster-xkt08-battery.gschema.xml`, then re-run `glib-compile-schemas` if needed.
-   **Battery percentage is missing:** Check `bluetoothctl info <DEVICE>` or `busctl` while connected to see whether `org.bluez.Battery1` is exposed by the device and BlueZ.
-   **Changes after editing files on Wayland:** Re-enable the extension or log out and log back in if GNOME Shell requires a session restart to reload modules or panel state.

## Privacy Considerations

-   All Bluetooth discovery and battery queries run locally against the system D-Bus (`org.bluez`) with no network or cloud services.
-   The Preferences UI displays device names/aliases and connection/battery status rather than exposing Bluetooth MAC addresses in labels.
-   Do not include real Bluetooth MAC addresses, hostnames, usernames, or unredacted system logs in public issues, screenshots, or documentation.

## Tested GNOME and BlueZ Versions

| Component | Tested Version / Environment | Notes |
| :--- | :--- | :--- |
| Operating System | Linux 6.11.0-17-generic (Ubuntu 24.04.5 LTS) | Wayland session |
| GNOME Shell | `46.0` | Verified GJS `Adw` 1.5 / `Gtk` 4.14 environment |
| BlueZ | `5.72` | Verified `ObjectManager.GetManagedObjects` on `/` |
| Verified Devices in Environment | `AB4088` (connected, `Battery1` 100%), `Monster Airmars XKT08` (paired, disconnected during test), `Elite XL 2S` (paired, disconnected during test) | Other Bluetooth devices and GNOME Shell versions beyond 46.0 have not been tested |

## Known Limitations

-   Only GNOME Shell `46` is listed in `metadata.json`; other GNOME Shell versions are untested.
-   Live testing in this environment was performed while `Monster Airmars XKT08` and `Elite XL 2S` were disconnected, and physical adapter removal/addition was not hot-plugged during testing.
-   To keep the top panel compact when multiple selected devices are active, device labels are shortened and joined with `·`, which may truncate very long device names.
-   No `LICENSE` file is currently present in the repository.
