# Local preview

For a local run, start System 1 on port 3000 with the Windows launcher in the project root. Verify that the address responds with the System 1 page, then open it in the user's browser and verify the rendered sign-in page before reporting it as live. When startup fails, report the observed error and inspect the logs in `backend/data`.

# Android and QR releases

Keep the QR destination current with every app and website release. Use the stable production install page for both the latest signed Android APK and the live website. Keep local test builds and QR codes separate. For Android changes increment the manifest version code and name, reuse the private signing key and run `powershell.exe -NoProfile -File companion/shift-android/build.ps1 <laptop-private-IPv4>`. Verify both QR destinations and APK checksums. Restart the local server after rebuilding. Include the generated production APK, install page and QR images with the portal release. Never publish backend/data, local test artifacts or private keys.
