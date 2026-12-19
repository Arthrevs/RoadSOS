# Android test build

`RoadSOS-FieldTest.apk` is a debug build of the web and Android code in this
repository, including the Back-button fix. It uses the live backend. Allow
installation from unknown sources to install it.

A different build with a newer screen design is in circulation. That design's
source is not in this repository yet, so it is not part of this APK.

To rebuild: `cd frontend && npm install && npm run apk`
