The second public beta of Adaptive Route Optimizer, for Windows 10 and 11.

**New:** the app has a new look, with the 3D hardware from the website behind every page heading, and a new icon. Everything works as before. The 3D stops whenever another window is in use, so it doesn't take anything from your game. Also fixed: Windows sometimes reported a broken connection when the app's engine had refused a request.

**Install:** download `Adaptive-Route-Optimizer-Setup.exe` below and run it. It brings everything it needs, and gets WireGuard only if you don't have it.

**Windows will probably warn you** about an unknown publisher, because the app isn't signed yet. Choose *More info*, then *Run anyway*. `SHA256.txt` holds the file's checksum if you want to compare it.

**Tested:** Setup on a clean Windows PC, with and without WireGuard, and timing a real home connection.

**Relay:** the server's setup now passes on real Ubuntu 22.04 and 24.04 machines. That found and fixed one fault: on 24.04 the server wasn't allowed to ping.

**Not proven yet:** the relay from a Windows PC, and a long session during a real match. The app won't lower your ping by itself; it finds out what makes your game lag.

Something wrong? Please [open an issue](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/issues).
