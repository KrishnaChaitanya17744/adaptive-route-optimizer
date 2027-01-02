The third public beta of Adaptive Route Optimizer, for Windows 10 and 11.

**Safer:** the installed app can't be used to run other programs' code through Electron's developer switches, and it checks its own program files when it starts. Other websites can't read anything from its engine. Malformed requests are refused cleanly, and a refused profile change no longer overwrites your saved profiles.

**Faster:** the heatmap and your session history open about a fifth faster the first time.

**New:** Settings shows which version you have.

**Install:** download `Adaptive-Route-Optimizer-Setup.exe` below and run it. It brings everything it needs, and gets WireGuard only if you don't have it.

**Windows will probably warn you** about an unknown publisher, because the app isn't signed yet. Choose *More info*, then *Run anyway*. `SHA256.txt` holds the file's checksum if you want to compare it.

**Tested:** Setup on a clean Windows PC, with and without WireGuard, and timing a real home connection.

**Relay:** the server's setup passes on real Ubuntu 22.04 and 24.04 machines.

**Not proven yet:** the relay from a Windows PC, and a long session during a real match. The app won't lower your ping by itself; it finds out what makes your game lag.

Something wrong? Please [open an issue](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/issues).
