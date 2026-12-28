# LandPulse

[Open LandPulse](https://4bhijith200.github.io/Landpulse/) to estimate a plot's area and perimeter from corners recorded with your phone. This is an experimental project.

## 28 December 2026 · Precision Pin

1. Stand over a corner, open the GPS tab and tap **Start Precision Pin**. Allow location and motion access if prompted. Keep the screen on.
2. Hold still for five seconds, then stay in place for at least 60 seconds. Detected movement restarts sampling. If motion data is unavailable, uncheck **Check phone motion during capture** and retry using GPS only.
3. Check the scatter plot. Green dots are retained samples and orange dots are outliers. The app rejects weak readings, weights retained positions by reported accuracy and skips unstable captures.
4. To check repeatability, return to the same corner, select **Check** for that point and repeat the capture. The offset shows the distance between the two results. The original point stays unchanged.

Precision Pin uses the smaller of **Max Acc** and 5 m. It requires at least 20 retained readings spanning 55 seconds. Spread and drift describe consistency. Even tightly clustered readings can be offset from the true boundary. Use a survey for legal boundaries.

The app draws plots locally without third-party maps. Saved corners remain in browser storage. Export them before clearing site data.

**Updating an installed copy** — Open the app online, close all LandPulse windows and tabs, then reopen it and look for Precision Pin on the GPS tab. Wait for **Ready offline** before leaving network coverage.
