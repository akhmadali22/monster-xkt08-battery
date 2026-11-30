# GNOME Bluetooth Battery Indicator

A lightweight GNOME Shell extension that displays the battery percentage
of a selected Bluetooth device in the GNOME top panel.

The initial implementation was developed and tested on Ubuntu 24.04.5
LTS with GNOME Shell 46 (Wayland), using a **Monster Airmars XKT08**
Bluetooth headset/earbuds as the target device.

> **Project status:** Initial implementation completed. The extension
> can read and display the device battery percentage while the device is
> connected. The layout was visually verified after logging out and
> logging back in to the GNOME session.

## Features

-   Displays a compact headphone indicator and battery percentage in the
    GNOME top panel, for example `🎧 100%`.
-   Reads Bluetooth connection state from BlueZ.
-   Reads battery percentage from the BlueZ `org.bluez.Battery1`
    interface.
-   Shows the indicator only while the configured device is connected.
-   Updates the displayed percentage when BlueZ emits a battery property
    change.
-   Uses GNOME Shell's GJS APIs and does not require a separate
    background daemon.

## Tested environment

  Component                          Tested configuration
  ---------------------------------- -----------------------
  Operating system                   Ubuntu 24.04.5 LTS
  GNOME Shell                        46
  Session                            Wayland
  Bluetooth service                  BlueZ
  Target device                      Monster Airmars XKT08
  Device battery reported by BlueZ   100% (`0x64`)

Other GNOME Shell versions, distributions, Bluetooth devices, and
desktop environments have not yet been verified.

## How it works

The extension communicates with BlueZ over the system D-Bus.

### D-Bus interfaces

  -----------------------------------------------------------------------------------
  Interface                           Property / signal       Purpose
  ----------------------------------- ----------------------- -----------------------
  `org.bluez.Device1`                 `Connected`             Determines whether the
                                                              configured device is
                                                              connected.

  `org.bluez.Battery1`                `Percentage`            Provides the battery
                                                              percentage.

  `org.freedesktop.DBus.Properties`   `Get`                   Reads the current
                                                              property values.

  `org.freedesktop.DBus.Properties`   `PropertiesChanged`     Notifies the extension
                                                              when connection or
                                                              battery properties
                                                              change.
  -----------------------------------------------------------------------------------

The target device object path in the tested setup was:

``` text
/org/bluez/hci0/dev_41_42_D9_17_B6_49
```

The device path contains the Bluetooth address. **Do not publish your
own device's Bluetooth address in a public repository unless you
explicitly intend to disclose it.** Replace the example address with a
placeholder in documentation and configure the actual device locally.

### Connection and battery-read sequence

1.  The extension creates a panel indicator and subscribes to BlueZ
    property-change signals.
2.  It reads `Connected` from `org.bluez.Device1`.
3.  If the device is connected, it requests `Percentage` from
    `org.bluez.Battery1`.
4.  When the device connects later, the `PropertiesChanged` signal
    triggers another battery read.
5.  When the battery percentage changes, the extension updates the panel
    label.
6.  When the device disconnects, the indicator is hidden and the cached
    percentage can be cleared.

**Important BlueZ behavior:** `org.bluez.Battery1` may not be available
while a device is disconnected or before its services have been
resolved. The extension must not assume that the battery interface
exists at startup. Read the connection state first, then read the
battery percentage only after the device is connected. Handle a
temporarily missing battery interface without crashing the extension.

## Project structure

The local extension directory used during development:

``` text
~/.local/share/gnome-shell/extensions/
└── monster-xkt08-battery@local/
    ├── extension.js
    └── metadata.json
```

A public repository can use a similar structure:

``` text
gnome-bluetooth-battery/
├── README.md
├── LICENSE
├── extension.js
├── metadata.json
└── .gitignore
```

The `LICENSE` file should be added after the maintainer chooses a
license. Do not assume that the project is MIT-licensed until that file
is deliberately added.

## Configuration

The initial prototype targets one Bluetooth device through a fixed BlueZ
object path in `extension.js`:

``` javascript
const DEVICE_PATH = "/org/bluez/hci0/dev_41_42_D9_17_B6_49";
```

To use the extension with another device, replace the path with the
device's BlueZ object path.

Find the connected device and its properties:

``` bash
bluetoothctl devices
bluetoothctl info XX:XX:XX:XX:XX:XX
```

Convert a Bluetooth address to the usual BlueZ object-path form:

-   Prefix: `/org/bluez/hci0/dev_`
-   Replace each `:` in the address with `_`

For example:

``` text
AA:BB:CC:11:22:33
```

becomes:

``` text
/org/bluez/hci0/dev_AA_BB_CC_11_22_33
```

The adapter component (`hci0`) may differ on systems with multiple
Bluetooth adapters. A future version should discover the device object
path dynamically instead of requiring users to edit JavaScript.

## Installation for development

1.  Create the extension directory:

    ``` bash
    mkdir -p ~/.local/share/gnome-shell/extensions/monster-xkt08-battery@local
    ```

2.  Copy `extension.js` and `metadata.json` into that directory.

3.  Check that the UUID in `metadata.json` matches the directory name:

    ``` json
    {
      "uuid": "monster-xkt08-battery@local",
      "name": "Bluetooth Battery Indicator",
      "description": "Displays the battery percentage of a selected Bluetooth device in the GNOME top panel.",
      "shell-version": ["46"]
    }
    ```

    This is an example metadata file. Adjust `shell-version` to the
    GNOME Shell versions actually tested by the project.

4.  Enable the extension:

    ``` bash
    gnome-extensions enable monster-xkt08-battery@local
    ```

5.  Check its status:

    ``` bash
    gnome-extensions info monster-xkt08-battery@local
    ```

6.  To disable it:

    ``` bash
    gnome-extensions disable monster-xkt08-battery@local
    ```

For development, restart or reload the extension after changing its
files. On GNOME Wayland, a full logout and login may be necessary to
apply some Shell or panel layout changes. Save open work before logging
out.

## Verifying BlueZ battery support

Before debugging the extension, verify that BlueZ reports a battery
value for the device:

``` bash
bluetoothctl info XX:XX:XX:XX:XX:XX
```

A device that exposes battery information may show output similar to:

``` text
Connected: yes
Battery Percentage: 0x64 (100)
```

`0x64` is hexadecimal for decimal `100`.

You can also inspect the D-Bus object:

``` bash
busctl tree org.bluez
busctl introspect org.bluez \
  /org/bluez/hci0/dev_XX_XX_XX_XX_XX_XX
```

Check whether `org.bluez.Battery1` is present while the device is
connected. Its absence while disconnected does not necessarily indicate
a fault.

## Troubleshooting

### The indicator does not appear

-   Confirm that the extension is enabled:

    ``` bash
    gnome-extensions info monster-xkt08-battery@local
    ```

-   Confirm that the configured `DEVICE_PATH` matches the device's BlueZ
    object path.

-   Confirm that the device is connected.

-   Check GNOME Shell logs:

    ``` bash
    journalctl -b _COMM=gnome-shell --no-pager
    ```

### The percentage is unavailable or a D-Bus error says `No such interface 'org.bluez.Battery1'`

The extension may be requesting the battery property before the device
is connected. Read `org.bluez.Device1.Connected` first, and only request
`org.bluez.Battery1.Percentage` after the connection state is true.

Some devices do not expose battery information through BlueZ. The
extension cannot display a percentage that the device or Bluetooth stack
does not provide.

### The label alignment does not change after editing

GNOME Shell may retain the previous extension or panel layout until the
session is restarted. On Wayland, log out and log back in, then check
the result. Also verify that the edited file is the one installed under
the extension UUID directory.

### Inspecting the device

``` bash
bluetoothctl info XX:XX:XX:XX:XX:XX
```

Use the actual device address locally. Avoid pasting or publishing it in
public issue reports unless necessary.

## Current limitations

-   The prototype uses a fixed Bluetooth device object path.
-   It is primarily tested with one device model.
-   It has not been validated across multiple Bluetooth adapters.
-   Device discovery and selection are not yet provided through a
    preferences UI.
-   Battery reporting depends on the Bluetooth device and BlueZ exposing
    `org.bluez.Battery1`.
-   The extension currently presents a simple text indicator rather than
    a detailed battery menu.
-   GNOME Shell compatibility beyond the tested version has not yet been
    established.

## Development roadmap

Suggested next steps, in priority order:

### 1. Make device selection configurable

-   Discover devices through BlueZ's `org.bluez.Adapter1` and
    `org.freedesktop.DBus.ObjectManager`.
-   Let users select a device instead of hardcoding a MAC-derived object
    path.
-   Persist the selected device using GNOME extension settings
    (`GSettings`).

### 2. Improve connection and D-Bus lifecycle handling

-   Handle device removal and re-pairing.
-   Handle Bluetooth adapter changes and multiple adapters.
-   Wait for service resolution where appropriate.
-   Handle temporary D-Bus errors and retry safely.
-   Cancel outstanding asynchronous calls and unsubscribe from signals
    when disabling the extension.
-   Avoid duplicate reads when a connection signal and an initial
    property read happen close together.

### 3. Improve the panel UI

-   Support configurable icons and label formats.
-   Improve vertical alignment across GNOME Shell themes and font
    rendering.
-   Consider a panel menu with device name, connection state, and
    battery percentage.
-   Keep the panel indicator compact and accessible.

### 4. Support multiple devices

-   Display more than one selected Bluetooth device.
-   Support separate left/right earbud battery levels when the device
    exposes them.
-   Distinguish headset, mouse, keyboard, and other Bluetooth device
    categories.

### 5. Improve compatibility and quality

-   Test against multiple GNOME Shell versions.
-   Add structured logging and clear error messages.
-   Add installation and upgrade instructions for public users.
-   Add screenshots and a short demonstration to the repository.
-   Validate metadata and extension behavior before publishing releases.

## Contributing

Contributions are welcome. Before submitting a change:

1.  Describe the problem and the expected behavior.
2.  Include GNOME Shell and distribution versions.
3.  Include relevant, sanitized logs.
4.  Avoid publishing Bluetooth MAC addresses, machine-specific paths, or
    other personal device information.
5.  Test connection, disconnection, and battery updates.
6.  Keep changes focused so regressions are easier to identify.

For bug reports, include whether the device reports a battery percentage
in `bluetoothctl info` while connected.

## Privacy

The extension needs access to local BlueZ D-Bus properties to read
device connection and battery information. The prototype does not need
an internet service or remote account. Do not include real Bluetooth
addresses, hostnames, usernames, or personal logs in public screenshots
or issue reports.

## License

No license has been selected in this project document. Choose and add a
license before inviting public contributions. Without an explicit
license, others generally do not receive the usual permissions to reuse,
modify, or redistribute the code.

## Acknowledgements

-   GNOME Shell and its GJS extension APIs.
-   BlueZ for Bluetooth device management and D-Bus interfaces.
