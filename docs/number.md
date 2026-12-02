## Number entities

Number entities let you set a value from the Remote, shown as a slider or as a value with − and + buttons. They are
created next to the [sensors](./sensor.md) of the same values; the sensors stay as they are.

- Bass control: −10 … +10 dB, steps of 1
- Treble control: −10 … +10 dB, steps of 1
- Vocal control (dialog enhancement): 0 … 5, steps of 1
- Center level control (temporary center level): −12 … +12 dB, steps of 0.5
- Subwoofer level control (temporary subwoofer level): −15 … +12 dB, steps of 0.5

**Prerequisite: Remote firmware 2.13.0 or higher.**

**Main zone only.**

They are created by default. You can switch them off during setup, and also later by running setup again to
reconfigure the integration: on the last page of the manual configuration, choose _Create number entities?_ → _No_.
Switch them on again the same way, with _Yes_.

When you switch them off, the integration no longer offers them to the Remote; remove them from your activities and
pages as well.

The ranges are the ones in the eISCP documentation. An AVR model with a smaller range sets the nearest value it
supports, and the entity then shows the value the AVR reports.

### A smaller range on a slider

The range of a number entity is fixed by the integration, but a slider widget on the Remote can use part of it: in the slider widget's settings, set its _min_ and _max_ (for example bass from −4 to +4 dB, or subwoofer from −6 to +6 dB). This only limits that one widget, so you can use a different range on each activity page.

### Older AVR models

Some older models change bass and treble in steps of 2 dB. On those models the slider can briefly show an in-between value (for example +3 dB) before it jumps to the value the AVR actually set.

The center and subwoofer levels are made for AVRs that set them in steps of 0.5 dB (such as the TX-RZ50). Older models that use whole dB steps for these levels may show and set different values than expected, for the sensors as well as the number entities.
