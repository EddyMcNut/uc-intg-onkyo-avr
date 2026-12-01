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

They are created by default. During setup, on the last page of the manual configuration, _Create number entities?_ →
_No_ leaves them out.

The ranges are the ones in the eISCP documentation. An AVR model with a smaller range sets the nearest value it
supports, and the entity then shows the value the AVR reports.
