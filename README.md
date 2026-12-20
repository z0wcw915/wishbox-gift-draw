# WishBox — Enchanted Gift Wish Draw

A public Gift Wish Draw (Secret Santa) web app backed by **Firebase Cloud Firestore** and **Firebase Anonymous Authentication**, wrapped in an Atelier Velvet & Champagne Gold aesthetic with interactive 3D gift-unwrapping animations.

## Features

- **Create a Gift Room** with room name, custom or generated room code, optional price range, optional event details/rules, and an option for the host to participate in the draw or organize as host-only.
- **Join via Room Code or Shareable Link (`?room=CODE`)** to preview room info and submit your private gift wish, quick wish ideas, and hints/links.
- **Host Member List & Match Studio**: Check the real-time participant roster, optionally inspect submitted wishes, remove duplicate/mistaken entries before drawing, and click **Match Now** (or **Re-Match All**).
- **Fair No-Self-Draw Algorithm**: Uses a uniform random derangement (`public/js/matching.js`) so every participant gives 1 gift and receives 1 gift, never drawing themselves — also enforced inside `firestore.rules`.
- **Interactive 3D Gift Unwrap & Privacy Curtain**: Celebratory shuffle animation, gold confetti burst, interactive wax-sealed parcel that opens into an ivory letterpress wish card, plus a one-click **Hide Screen** privacy curtain.
- **Live Firebase Mode + Built-in Demo Sandbox**: Connects directly to Firebase Modular Web SDK v11 (`Cloud Firestore` + `Anonymous Auth`), or runs immediately in Local Demo Mode so you can test the full multi-person draw right away.

## Project Structure

```
gift-wish-draw/
├── public/
│   ├── index.html            # Main single-page application
│   ├── styles.css            # Velvet & Gold design system + 3D gift animations
│   └── js/
│       ├── firebase-config.js # Firebase config loader (static, local modal, or /__/firebase/init.json)
│       ├── store.js          # Cloud Firestore v11 adapter + Local Demo adapter
│       ├── matching.js       # Uniform random derangement & room code helpers
│       ├── effects.js        # Starlight bokeh canvas & confetti physics
│       └── app.js            # UI state & interactive event controller
├── firebase.json             # Firebase Hosting, Firestore, and Anonymous Auth config
├── firestore.rules           # Hardened Cloud Firestore Security Rules
└── firestore.indexes.json    # Firestore indexes configuration
```

## Publishing to GitHub Pages

This repository includes `.github/workflows/deploy-pages.yml` to automatically publish `public/` to **GitHub Pages** whenever you push to `main`:

1. Push this project to a public GitHub repository.
2. In your repository **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Your public WishBox page will be live at `https://<your-username>.github.io/<repo-name>/`.

> **Multi-device rooms on GitHub Pages:** To let everyone opening your public link share the same live Firestore rooms automatically, paste your Firebase Web App config into `STATIC_FIREBASE_CONFIG` in `public/js/firebase-config.js` (Firebase web configs are public identifiers; access is protected by `firestore.rules`).

## Connecting & Deploying to Firebase

### Option A: Quick Connect (Existing Firebase Project)
1. In the Firebase Console, enable **Authentication → Anonymous** and create a **Cloud Firestore** database.
2. Deploy `firestore.rules` to your project (or paste it into the Firestore Rules tab).
3. Click **Demo Mode · Connect Firebase** in the top-right bar of the app and paste your Firebase Web App config — or fill in `STATIC_FIREBASE_CONFIG` in `public/js/firebase-config.js`.

### Option B: Deploy Public Page via Firebase CLI (requires Node.js >= 20)
```bash
npx -y firebase-tools@latest login
npx -y firebase-tools@latest use <YOUR_PROJECT_ID>
npx -y firebase-tools@latest deploy --only auth,firestore:rules,hosting
```
When hosted on Firebase Hosting, WishBox automatically loads `/__/firebase/init.json` and connects to your project with zero manual config edits.
