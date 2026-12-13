# Rangkai

Rangkai adalah aplikasi penjadwalan mahasiswa untuk pengumpulan **AOL Software Engineering BINUS**. Mahasiswa bisa mengatur tugas dan agenda sendiri, membagi pekerjaan dalam tim, serta mengajukan jadwal untuk disetujui ketua. Salah satu alur utama memperlihatkan bagaimana tim mengganti sesi ketika penanggung jawab berhalangan, dengan pemeriksaan bentrok sebelum jadwal disimpan.

**Aplikasi** · [rangkai-scheduler.vercel.app](https://rangkai-scheduler.vercel.app/)

**Akses Demo** · Versi ini menggunakan akun yang disiapkan untuk pengujian. Pendaftaran mandiri belum dibuka. Akun demo Ketua dan Anggota disampaikan kepada penguji melalui lampiran pengumpulan terbatas.

## Fitur dan peran

| Ruang atau peran | Fitur yang tersedia |
| --- | --- |
| **Personal** | Buat tugas satu atau beberapa sesi, atur prioritas dan deadline opsional, tandai selesai, serta edit tugas yang belum memiliki sesi tersimpan. Gunakan **Cari waktu** untuk melihat usulan sebelum menyimpan. Sesi tersimpan bisa dijadwalkan ulang atau dibatalkan. Penghapusan tugas juga membersihkan sesi Personal yang terkait. |
| **Hari Ini dan Kalender** | Lihat jadwal hari ini, tugas yang perlu perhatian, dan kalender pekanan. Buat, edit, atau hapus **Agenda tetap**. Tanggal dan jam mengikuti zona aktif dengan format 24 jam. Penanda deadline Tim menunjukkan batas akhir, sementara sesi disetujui mengisi jam di kalender. |
| **Asisten Personal** | Ubah permintaan bahasa Indonesia menjadi draf yang bisa diedit. **Susun rencana** menghitung slot melalui FastAPI. Form manual tetap tersedia jika provider AI gagal. Slot baru masuk Kalender setelah konfirmasi pengguna. |
| **Ketua Tim** | Buat tim, bagikan kode, dan tugaskan pekerjaan dengan deadline saja atau dengan sesi. Tinjau usulan awal, sesi pengganti, dan perpanjangan deadline yang tersedia. Kelola catatan proyek serta tugas, dan lihat ringkasan beban anggota. |
| **Anggota Tim** | Gabung dengan kode, lihat tugas yang ditugaskan, perbarui progres dan checklist tugas sendiri, ajukan sesi, atau laporkan berhalangan dan cari pengganti. Perpanjangan deadline dapat diajukan untuk tugas aktif yang hanya memiliki deadline. |
| **Kedua peran** | Lihat Kalender Tim dan riwayat keputusan sesuai akses. Lonceng menampilkan notifikasi terkait tugas dan keputusan. Pengaturan menyediakan nama tampilan, kata sandi, zona waktu, serta tema. Panduan penggunaan tersedia di **Bantuan**. |

Agenda Personal dibatasi ke pemilik. Dalam alur Tim, bentrok dengan agenda Personal tampil sebagai waktu yang tidak tersedia.

## Struktur repo

| Folder | Isi |
| --- | --- |
| [`frontend/`](frontend/) | React, TypeScript, Vite, Tailwind CSS, dan Supabase Auth. Termasuk halaman aplikasi, tes frontend, dan konfigurasi Vercel. |
| [`backend/`](backend/) | FastAPI, mesin pencarian jadwal, integrasi provider AI, serta tes API dan aturan penjadwalan. |
| [`supabase/`](supabase/) | Konfigurasi Supabase dan migrasi SQL untuk skema PostgreSQL, Row Level Security, dan fungsi transaksi. |

## Jalankan lokal di Windows

Siapkan **Python 3.11 atau lebih baru**, **Node.js 22.12 atau lebih baru**, npm, dan proyek Supabase pengembangan yang sudah menerima migrasi di bawah. Gunakan URL proyek serta *publishable key* dari proyek yang sama di frontend dan backend. Buat akun uji lewat Supabase Auth untuk proyek pengembangan.

Root repo adalah folder hasil clone yang berisi `README.md`, `frontend/`, `backend/`, dan `supabase/`.

### Backend

Mulai dari root repo di PowerShell.

```powershell
Set-Location .\backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Isi `backend/.env` berdasarkan [contoh konfigurasi backend](backend/.env.example).

| Variabel | Penggunaan |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | URL proyek dan *publishable key* untuk akses Data API dengan sesi pengguna. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Groq untuk parsing Asisten Personal secara default dan ringkasan Tim. Kunci bisa dikosongkan untuk menguji alur manual. |
| `ASSISTANT_PROVIDER`, `ASSISTANT_MODEL` | Provider parsing Personal (`groq` atau `gemini`) dan nama model pengganti jika diperlukan. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Konfigurasi alternatif saat `ASSISTANT_PROVIDER=gemini`. |

Jalankan FastAPI dari folder backend.

```powershell
.\.venv\Scripts\python.exe -m uvicorn main:app --env-file .env --host 127.0.0.1 --port 8000
```

### Frontend

Buka terminal PowerShell kedua dan mulai dari root repo.

```powershell
Set-Location .\frontend
npm.cmd ci
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
```

Isi `VITE_SUPABASE_URL` dan `VITE_SUPABASE_PUBLISHABLE_KEY` di `frontend/.env.local`. Ganti nilai contoh jika memakai proyek pengembangan lain. Simpan kunci provider AI di `backend/.env`.

Jalankan Vite dari folder `frontend/` di terminal kedua.

```powershell
npm.cmd run dev
```

Buka [http://127.0.0.1:5173/](http://127.0.0.1:5173/). Vite meneruskan `/api` dan `/health` ke FastAPI. Respons [FastAPI langsung](http://127.0.0.1:8000/health) dan [lewat proxy Vite](http://127.0.0.1:5173/health) seharusnya sama, yaitu `{"status":"ok"}`.

## Migrasi Supabase

File di [`supabase/migrations/`](supabase/migrations/) dijalankan menurut urutan timestamp. Gunakan proyek pengembangan saat menyiapkan lingkungan baru. Jika skema proyek lama pernah dibuat lewat SQL Editor, cocokkan dulu riwayat migrasinya dengan repo.

Mulai dari root repo dan gunakan Supabase CLI melalui `npx.cmd supabase` di Windows. Ganti `PROJECT_REF` dengan ref proyek pengembangan, lalu periksa riwayat dan daftar perubahan sebelum menerapkannya.

```powershell
npx.cmd supabase login
npx.cmd supabase link --project-ref PROJECT_REF
npx.cmd supabase migration list --remote
npx.cmd supabase db push --remote --dry-run
```

Setelah daftar perubahan ditinjau dan targetnya benar, jalankan `npx.cmd supabase db push --remote` dari root repo. Langkah migrasi mengatur skema dan izin, sedangkan akun penguji disiapkan melalui Auth. [Panduan migrasi Supabase](https://supabase.com/docs/guides/deployment/database-migrations)

## Tes

**Build dan tes frontend**

Mulai dari root repo.

```powershell
Set-Location .\frontend
npm.cmd run build
node --test
```

**Tes backend**

Mulai dari root repo.

```powershell
Set-Location .\backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -q
```

**Regresi migrasi dan konkurensi Personal** (opsional). Skrip membuat klaster PostgreSQL sementara, menerapkan semua migrasi, lalu menguji izin dan transaksi dengan role `authenticated`. Sesuaikan lokasi `bin` dengan instalasi PostgreSQL lokal.

Mulai dari root repo.

```powershell
Set-Location .\backend
.\.venv\Scripts\python.exe tests/personal-edit-concurrency.py 'C:\Program Files\PostgreSQL\18\bin'
```

**Regresi SQL Tim dan Personal dengan PGlite** (opsional). Jalankan dari root setelah paket `@electric-sql/pglite` tersedia dan `RANGKAI_PGLITE_DIST` menunjuk ke folder `dist` paket tersebut.

```powershell
node backend/tests/team-unavailability-db.mjs
```

Tes otomatis menggunakan fixture atau database sementara. Untuk UAT dua akun, gunakan akun pada lampiran terbatas untuk mencoba pengajuan anggota, keputusan ketua, dan pemindahan sesi ke Kalender Tim.

## Atribusi dan lisensi

- Antarmuka memakai [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/), dan [Tailwind CSS](https://tailwindcss.com/). Daftar dependensi tercatat di [`frontend/package.json`](frontend/package.json).
- API memakai [FastAPI](https://fastapi.tiangolo.com/) dan [Uvicorn](https://www.uvicorn.org/). Autentikasi dan data memakai [Supabase](https://supabase.com/) dan [PostgreSQL](https://www.postgresql.org/). Integrasi AI memakai [Groq](https://groq.com/) serta opsi [Gemini](https://ai.google.dev/). Deployment web memakai [Vercel](https://vercel.com/).
- [Inter](https://rsms.me/inter/) tercantum sebagai pilihan font di [stylesheet](frontend/src/index.css), dengan font sistem sebagai cadangan. Ikon Rangkai dirender oleh [komponen lokal](frontend/src/RangkaiMark.tsx).
- Belum ada file `LICENSE` untuk kode Rangkai. Tim masih perlu menetapkan lisensi proyek. Dependensi pihak ketiga mengikuti lisensi masing-masing.
