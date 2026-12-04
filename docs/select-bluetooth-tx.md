# Select Bluetooth Transmitter

As from v1.1.0 this integration offers a 'select' entity for the AVR's Bluetooth transmitter.

This entity offers a drop down with the options `Off`, `On (Tx)` and `On (Main + Tx)`, the same choices as in the
AVR's web setup (Hardware → Bluetooth → Transmitter). It also shows the current setting.

The AVR does not report a change of this setting by itself. After you select an option, the integration asks the AVR
for the setting right after the change, and a few more times if the AVR does not report the new setting yet. So the
select shows the new option **once the AVR confirmed it**, usually within a second, at most a few seconds later. While
a change is not confirmed by the AVR yet, the integration does not send another change: the Remote shows an error;
try again a few seconds later.

Instead of using the select, you could also use simple commands in your activities (they follow the same rules):

- BLUETOOTH_TX_OFF
- BLUETOOTH_TX_ON_TX
- BLUETOOTH_TX_ON_MAIN_TX

**Main zone only**: the transmitter is a setting of the whole AVR.

The commands are not in the official eISCP documentation; they are the ones the AVR's web setup uses (tested on a
TX-RZ50). Other models may not support them.

If not needed, you can disable this select entity during (re)configuration of the integration: on the last page of
the manual configuration, choose _Create Bluetooth transmitter select entity?_ → _No_ (default: _Yes_).
