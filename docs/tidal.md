## Tidal

As your AVR can logon to Tidal with your account, the integration can be used to browse the Tidal menu.

This integration will try to collect the album art, artist, title and album. All this is collected from the AVR, this integration does not communicate with Tidal directly. All commands, like `browse`, `play/pause`, `next` and `previous`, will be send to the AVR, the AVR will handle the communication with the Tidal service.

### Prerequisite: Add your Tidal account to the AVR

Use the AVR menu/settings or _Controller app of your AVR_ to logon to Tidal, these examples are of the Onkyo Controller App and a TX-RZ50:

- select source: NET
- select subsource: Tidal

  ![](../screenshots/app-net.jpg)

- logon with your Tidal credentials

  ![](../screenshots/app-tidal-login.jpg)

- now you can browse the Tidal menu in the Controller app

  ![](../screenshots/app-tidal-menu.jpg)

### Tidal activity

To set up an Activity for Tidal, have a look at these screenshots:

- Create activity and prevent sleep

  ![](../screenshots/prevent-sleep.png)

- On sequence, Input source: select `tidal`

  ![](../screenshots/tidal-on.png)

- User interface, add mediawidget for the AVR with maximum size

  ![](../screenshots/media-widget.png)

- Button mapping: map to the buttons you prefer (for example previous/next can be mapped to channel up/down):
  - volume up/down
  - play/pause
  - previous/next
  - mute

    ![](../screenshots/spotify-next.png)

Commands on the remote will only work if you can also use those commands directly in your Tidal app, that depends on the subscription you have for Tidal.

### Starting the activity with the AVR in standby

After switching on from standby, the AVR needs time before it accepts network commands, while for example HDMI inputs are ready much sooner. With `Modern` network navigation, and when your AVR reports that its network part is ready, the integration holds the input selection until then and checks that the AVR really selected Tidal. So no delay is needed between `switch on` and the Input source step. With `Legacy` network navigation, add a delay of about 20 seconds between these steps.

### Change setting directly on the Unfolded Circle Remote

It's recommended to _disable_ the setting `Coverflow in media browser` to get the best experience for navigating the Tidal menu through this integration. To do so, click in the top right corner of the screen on the remote, select Settings > User Interface > Coverflow in media browser: off.

![](../screenshots/tidal-remote-settings.png)

### Browse Tidal

The mediabrowser of Unfolded Circle combined with your AVR being logged on to the Tidal service make it possibe to scroll through the Tidal menu just like you would do with the Controller app of your AVR or navigating the menu on you AVR using your TV.

The menu options can differ from the options of the Tidal app on your phone, they will match with what the app of your AVR offers you (see screenshot in `Prerequisite: Add your Tidal account to the AVR` above).

Some screenshots:

![](../screenshots/tidal-browse1.jpg)

![](../screenshots/tidal-browse2.jpg)

![](../screenshots/tidal-browse3.jpg)

![](../screenshots/tidal-playing.jpg)

**When you want to go back in menu options, it's best to use `Tidal Main Menu` or `Back` at the top of the options, the back button in the Media Browser itself does not yet set the AVR state one step back in menu navigation so you could get into unexpected behavior using the back option of the Media Browser.**

### Service mode

In case browsing/selecting is not working reliably for you, in WebConfigurator select `Configure integration`, find `Network service navigation` and set that to `Legacy` instead of the default value. Make sure you complete the configuration by clicking next a few times so reconfigure completes and closes itself.

![](../screenshots/network-service-navigation.png)

### Note

If selecting `tidal` as Input source does not work, check the manual of your AVR to see if Tidal is even available as selectable input on the AVR:

- your AVR _does_ have a Tidal input and you use legacy navigation: run setup of this integration again and increase the value for 'NET sub-source selection delay'
- your AVR does _not_ have a Tidal input, just try `net`, see [input-selector](./input-selector.md#net) for more info
- your AVR does _not_ have a `net` input, this setup is not possible, in that case you can use the Tidal app on your phone and if the Tidal app allows then send music to your AVR using Bluetooth, Airplay or ChromeCast
