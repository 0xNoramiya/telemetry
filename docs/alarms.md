# Alarms

The defaults below are starting points. They are not validated thresholds and
not financial advice. Every limit and delay can be changed per token in the app
(Bedside, then Alarm limits), and the source of truth is `DEFAULT_THRESHOLDS`
and `ALARM_META` in [`server/src/protocol.ts`](../server/src/protocol.ts).

## The table

| Priority | Alarm | Fires when (default) | Must hold for | Reads |
| --- | --- | --- | --- | --- |
| HIGH | Liquidity arrest | Pool reserve falls 50% within 5 minutes | 15 s | G1 pool reserve and total reserve |
| HIGH | Insider dump | One watched insider wallet sells 2% of supply, or insiders together sell 5%, within 10 minutes | none | G2 trades, token info, top holders |
| HIGH | Crash | Price falls 40% within 5 minutes and sells are at least 80% of 5 minute volume | 10 s | G1 price, G5 5 minute flow |
| MEDIUM | Haemorrhage | Price falls 20% within 15 minutes | 30 s | G1 price |
| MEDIUM | Sell pressure | 15 minute sell volume is 3 times buy volume, with twice as many sellers as buyers, and the selling is at least 0.5% of the pool | 60 s | G5 15 minute flow |
| MEDIUM | Security change | GT score falls 20 points since admission, a mint or freeze authority becomes active, or the token is newly flagged as a honeypot | none | token info |
| MEDIUM | Concentration rising | Top 10 holders gain 10 points of supply within 1 hour | none | top holders, token info |
| LOW | Drift | Price falls 10% within 1 hour | 60 s | G1 price |
| LOW | Can't exit cleanly | Your position is more than 5% of the monitored pool's reserve | 60 s | G1 pool reserve, wallet balance |
| TECHNICAL | Leads off | No data for 3 minutes, or the stream is down | none | stream health |

Only one of crash, haemorrhage and drift is shown for a token at a time: the
most severe one that is true.

Flags that were already true when a token was admitted (an active mint
authority, a low GT score) are shown on the bed as admission notes. They do not
alarm. An alarm means something changed.

## How an alarm behaves

**Delay.** The condition has to stay true for the delay before anything sounds.
Crossings that did not last are counted and shown in the burden report as
"filtered by delay".

**Hysteresis.** An alarm that fired at 20% does not clear at 19.9%. The value
has to recover to 75% of the limit first, so an alarm sitting on its limit does
not flicker on and off.

**Latching.** A HIGH alarm stays on screen after its condition clears, until
someone acknowledges it. A rug that happened while you were asleep should still
be on the screen when you wake up.

**Silence and acknowledge.** Silence stops the sound for 2 minutes; the alarm
stays active and sounds again if nobody acknowledges it. Acknowledge says "I
have seen this": the alarm goes quiet and stays quiet until the condition
clears and comes back.

**Escalation.** A MEDIUM alarm that nobody acknowledges for 10 minutes, and
that has become at least 25% more severe, sounds as HIGH.

**Rapid response.** On the Seeker tier, a HIGH alarm that nobody acknowledges
for 60 seconds is also pushed to a paired second phone.

**Reminders.** An unacknowledged HIGH alarm re-sounds every 60 seconds.

## What each priority does on the phone

| Priority | Colour | Flash | Sound | Screen |
| --- | --- | --- | --- | --- |
| HIGH | Red | Fast | Ten-pulse burst, looping | Full-screen over the lock screen |
| MEDIUM | Yellow | Slow | Three pulses | Heads-up notification |
| LOW | Cyan | Steady | Single tone | Notification |
| TECHNICAL | Grey | Steady | Short tone | Notification |

Priority is never carried by colour alone: every alarm also carries its marks,
`!!!` for HIGH, `!!` for MEDIUM and `!` for LOW, the way a bedside monitor
prints them in front of an alarm message, and the alarm screen says the word.
Colour is used for nothing else in the app, so a coloured thing on the screen
always means an alarm. Flashing is confined to the block holding the marks,
never the whole screen, and holds steady for anyone who has asked their phone
to reduce motion.

The colour, flash and burst patterns follow the conventions of IEC 60601-1-8,
the standard for medical alarm signals. This is a design reference only.
Telemetry is not a medical device and makes no claim of compliance.

## Alarm burden

A monitor that alarms too often teaches its user to ignore it. The burden
report (in the app, under Burden) shows for the last 7 days:

- how many alarms fired, and how many a day;
- how many you acknowledged;
- how many you acted on, meaning you exited that position within 10 minutes;
- how many crossings the delay kept quiet.

When a MEDIUM or LOW alarm has fired four or more times on a token and you
never acted on it, the report suggests raising its limit by half. It never
suggests loosening a HIGH alarm. Drills and replays are not counted.
