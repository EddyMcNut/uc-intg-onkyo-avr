## Spotify

It's best to create an activity for Spotify and select it when you send music from your Spotify app to your AVR. Next time you select this activity and hit `play` on the remote, it will try to continue where you left it last time.

This integration will try to collect the album art, artist, title and album. All this is collected from the AVR, this integration does not communicate with Spotify directly. Also `play/pause`, `next` and `previous` will be send to the AVR, the AVR will handle the communicatio with your Spotify app.

### Spotify activity

To set up an Activity for Spotify, have a look at these screenshots:

- Create activity and prevent sleep

  ![](../screenshots/prevent-sleep.png)

- On sequence, Input source: `spotify`

  ![](../screenshots/spotify-on.png)

- User interface, add mediawidget for the AVR with maximum size

  ![](../screenshots/media-widget.png)

- Button mapping: map to the buttons you prefer (for example previous/next can be mapped to channel up/down):
  - volume up/down
  - play/pause
  - previous/next
  - mute

    ![](../screenshots/spotify-next.png)

Previous/Next on the remote will only work if you can also use previous/next directly in your Spotify app, that depends on the subscription you have for Spotify.

### Starting the activity with the AVR in standby

After switching on from standby, the AVR needs up to about 20 seconds before it accepts network commands, while for example HDMI inputs are ready much sooner. With `Modern` network navigation, and when your AVR reports that its network part is ready, the integration holds the Spotify input selection and `play/pause` until then, and sends them in the order of your activity. So an activity like this works without long delays:

- switch on
- Input source: `spotify`
- `play/pause`

With `Legacy` network navigation, keep delays between these steps.

`play` continues the last music played with Spotify on the AVR, also when the Spotify app on your phone is not connected to the AVR at that moment.

If selecting `spotify` as Input source does not work, check the manual of your AVR to see if Spotify is even available as selectable input on the AVR:

- your AVR _does_ have a Spotify input and you use legacy navigation: run setup of this integration again and increase the value for 'NET sub-source selection delay'
- your AVR does _not_ have a Spotify input, just try `net`, see [input-selector](./input-selector.md#net) for more info
- your AVR does _not_ have a `net` input, this setup is not possible, in that case you can use the Spotify app on your phone and if the Spotify app allows then send music to your AVR using Bluetooth, Airplay or ChromeCast
