# KampusAI Full-stack — Kelompok X3
Gunakan Node.js 22.13+ (disarankan Node 24 LTS). Ekstrak ZIP, buka folder KampusAI-Fullstack di VS Code.
Terminal 1: `cd backend`, `npm install`, `npm run dev`.
Terminal 2: `cd frontend`, `npm install`, `npm run dev`.
Buka alamat Vite (biasanya http://localhost:5173). Daftar akun baru, lalu uji modul dan kuis. Database SQLite otomatis dibuat di backend/database/kampusai.db. Progres dan hasil tersimpan per akun. Jangan unggah database ke GitHub. JWT disimpan di sessionStorage untuk prototipe lokal; deployment publik memerlukan HTTPS, pembatasan percobaan login dan penguatan keamanan. Backend menggunakan node:sqlite bawaan Node, tanpa instalasi SQLite terpisah.
