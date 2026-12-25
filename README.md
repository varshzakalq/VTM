# 💿 VTM — Printed CD Music Player & Audio Archive

> A tactile Android music app designed around the physical nostalgia of printed Compact Discs (CDs), 3D sleeve envelopes, and studio shelf archives.

VTM bridges modern streaming with physical media aesthetics. Instead of plain list items, tracks are rendered as shiny metallic Compact Discs with artwork printed directly onto the disc surface, stacked inside 3D paper sleeves and standing on audio bookshelves.

---

## 📸 Screenshots

| 3D Search Envelopes | Playlist Bookshelf & Envelopes | Printed CD Full Player |
| :---: | :---: | :---: |
| <img src="screenshots/search_envelopes.jpeg" width="240" /> | <img src="screenshots/playlist_bookshelf.jpeg" width="240" /> | <img src="screenshots/full_player.jpeg" width="240" /> |

---

## 🌟 Highlights & Features

### 💿 Printed CD Aesthetic
- **Disc Artworks**: Album artwork and custom graphics printed directly onto metallic silver CD faces with clear polycarbonate clamp rings and specular reflections.
- **Full Player & Mini Player**: Spinning mini disc on the floating bottom bar and a half-visible top CD disc stage on the expanded player card.
- **Straight Arc Seek Scrubber**: Smooth horizontal SVG audio progress line with real-time timestamp tracking.

### ✉️ 3D Stacked Search Envelopes
- Search results present as a stacked deck of 3D paper envelopes (`.env-card`).
- Tapping or scrolling through envelopes smoothly slides the printed CD out of its right pocket onto the left.

### 📚 "The Personal Curation" Bookshelf
- An interactive shelf of standing CD jewel-case spines with vertical spine typography.
- Selecting any spine pulls it forward to display the full album artwork and track details.
- 3D folder envelopes for Liked Songs and custom Saved Playlists.

### 🎨 Press Lab — Custom CD Cover Creator
- Custom-press your own CD disc artwork!
- Choose single album cover art OR auto-generate a 2×2 4-quadrant mosaic collage from playlist tracks directly onto the CD face.

### 🎨 Refreshing Palette & Theme Engine
- Includes 5 dynamic appearance themes:
  - **Tangerine Light** (Paper & Sun)
  - **Solar Light** (Warm Amber)
  - **Cobalt Light** (Electric Blue)
  - **Crimson Night** (Fiery Dark Red)
  - **Ember Night** (Slate Dark)
- Configurable offline storage quota cap (50 MB / 150 MB / 500 MB / 1 GB).

---

## 🚧 Active Development & Upcoming Features

- [ ] **Custom Playlist CD Thumbnails**: Enhanced custom cover uploader and dynamic 4-quadrant artwork collage editor for saved playlist CD disc faces.
- [ ] **Track & Playlist Sharing**: Native Android system share sheet integration and deep-link generation for tracks, albums, and custom CD pressings.

---

## 🏗️ Architecture

```
                                  +---------------------------------------+
                                  |      Android App Shell (Kotlin)       |
                                  |   (Single BackgroundWebView + Keep-   |
                                  |      Alive Foreground Service)        |
                                  +---------------------------------------+
                                                      │
                                                      ▼
+------------------------------------+    +---------------------------------------+
|        Frontend Web UI             |    |        Python Backend (Chaquopy)      |
|  - HTML5 / CSS3 (3D Transforms)    |    |  - Flask Local Loopback Server        |
|  - Modular JS State Architecture   |--->|  - ytmusicapi (YouTube Music API)     |
|  - Custom Web Audio Preview Chimes |    |  - yt-dlp (Stream Extraction)         |
+------------------------------------+    |  - SQLite User Auth                   |
                                          +---------------------------------------+
```

---

## 🚀 Getting Started

### Prerequisites
- Android Studio Hedgehog (2023.1.1) or newer
- JDK 17
- Python 3.8+ (for host Chaquopy compilation)
- Android SDK API 34+

### Building the App
1. Clone this repository:
   ```bash
   git clone https://github.com/varshzakalq/VTM.git
   cd VTM
   ```
2. Open the project in Android Studio.
3. Sync Gradle and build the debug APK:
   ```bash
   ./gradlew assembleDebug
   ```
4. Run the app on an Android device or emulator.

---

## 🛠️ Tech Stack
- **Android**: Kotlin, AndroidX, WebView
- **Python Runtime**: Chaquopy 17.0, Python 3.11+, Flask, `ytmusicapi`, `yt-dlp`
- **Frontend**: Vanilla ES6+, CSS3 3D Transforms, Web Audio API, SVG Icon Sprites

---

## 📄 License
Distributed under the MIT License. See `LICENSE` for details.
