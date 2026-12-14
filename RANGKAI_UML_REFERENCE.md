# Rangkai — Referensi UML as-built


## 1. Project Overview

Rangkai adalah aplikasi manajemen waktu dan kerja tim. Ruang Personal menyimpan tugas, agenda tetap, penyelesaian, serta sesi kalender. Ruang Tim mengatur keanggotaan, penugasan, progres, permintaan jadwal dan keputusan ketua. Asisten Personal mengubah instruksi bahasa alami menjadi input terstruktur untuk planner. Sumber orientasi: [README](README.md), [shell workspace](frontend/src/PersonalWorkspace.tsx), [API utama](backend/main.py), [router Tim](backend/teams.py).

Audit statis per 14 Desember 2026 atas branch `main`, commit `1b99be328ee92d1be998bd02f4e3f781649d957b`. Referensi berasal dari source tracked dan urutan migrasi Git. Perubahan lokal yang sudah ada pada `frontend/.env.example` dikecualikan. Tidak ada eksekusi tes, migrasi, request produksi atau verifikasi deployment. File tes dalam `backend/tests/` dan `frontend/tests/` menunjukkan cakupan yang ditulis, tanpa bukti hasil eksekusi audit ini.

Stack: React 19, TypeScript, Vite, Tailwind CSS dan Supabase JS di browser. FastAPI, Pydantic, Uvicorn untuk pengembangan lokal, HTTPX/AnyIO serta zoneinfo/tzdata di backend. Supabase Auth dan Data API/PostgREST mengakses PostgreSQL. Groq dan Gemini menangani interpretasi AI sesuai konfigurasi. Referensi: [package.json](frontend/package.json), [requirements](backend/requirements.txt), [konfigurasi frontend](frontend/src/supabase.ts), [provider](backend/assistant.py).


## 2. Actors and Access Control

| Aktor | Hak dan batas | Bukti |
| --- | --- | --- |
| Pengunjung | Daftar, konfirmasi email bila alur Auth memerlukannya, masuk. Health publik. | [SignUpForm](frontend/src/SignUpForm.tsx), [main.tsx](frontend/src/main.tsx), [health](backend/main.py#L467) |
| Pengguna personal | Mengelola profil dan data sendiri, memakai asisten, membuat atau bergabung dengan tim. Personal merupakan konteks akun, tanpa role database tambahan. | [RLS personal](supabase/migrations/20261209074242_initial_personal.sql), [router Tim](backend/teams.py#L160) |
| Anggota tim | Melihat roster, tugas, kalender dan status tim sendiri. Assignee dapat mengajukan waktu, melaporkan dampak pada sesi sendiri, meminta perpanjangan yang memenuhi syarat, serta mengelola status/checklist tugasnya. | [rangkai_team_role](supabase/migrations/20261210140000_team_approval.sql#L59), [router Tim](backend/teams.py#L160), [detail final](supabase/migrations/20261211150000_team_deadline_extensions.sql#L106) |
| Ketua tim | Hak baca tim, kode undangan, catatan proyek, assign ke anggota termasuk diri sendiri, edit/batal/hapus bersyarat, progres/checklist tugas tim, keputusan jadwal/deadline, dan tinjauan opsi. Aksi pengajuan sebagai assignee tetap memerlukan identitas assignee. | [require_leader dan require_task_editor](backend/teams.py#L160), [assign final](supabase/migrations/20261214100000_allow_team_leader_self_assignment.sql) |
| Layanan pendukung | Supabase Auth menerbitkan sesi, Data API menerapkan RLS/RPC, provider AI menerima input interpretasi atau fakta ringkasan. Tidak ada role admin aplikasi pada skema keanggotaan. | [supabase.ts](frontend/src/supabase.ts), [request_supabase](backend/main.py#L300), [assistant.py](backend/assistant.py) |

Browser memantau sesi Supabase dan mengirim `Authorization: Bearer` ke API. `session_token` mewajibkan keberadaan bearer dan memberi `Cache-Control: no-store`. `request_supabase` meneruskan token pengguna bersama publishable key, sehingga identitas dan otorisasi data bersumber dari Supabase. Router Tim melakukan pemeriksaan awal dan SQL memeriksa `auth.uid()`, membership, role dan kepemilikan kembali. Akses profil ditautkan ke `auth.users`. Kalender Tim memakai data tim yang dicakup RPC, sementara slot komit juga berada pada kalender personal assignee. Referensi: [main.py](backend/main.py#L258), [team_router](backend/teams.py#L160), [team SQL](supabase/migrations/20261210140000_team_approval.sql).


## 3. Complete Feature Inventory

Status **terimplementasi** berarti jalur kode tersedia. Status runtime dan konfigurasi provider aktual belum diverifikasi.

| Area | Terimplementasi | Parsial atau tidak tersedia | Sumber |
| --- | --- | --- | --- |
| Auth dan akun | Daftar, masuk, keluar lokal, setup/update nama tampilan, ubah password dengan verifikasi password lama. | Konfirmasi email tergantung Auth proyek. Tidak ditemukan UI pemulihan password, hapus akun atau manajemen admin. | [SignUpForm](frontend/src/SignUpForm.tsx), [App](frontend/src/main.tsx), [AccountSecurity](frontend/src/AccountSecurity.tsx), [Supabase client](frontend/src/supabase.ts) |
| Personal | CRUD tugas, selesai/buka kembali, agenda tetap, pencarian dan simpan sesi, pindah/batalkan sesi, kalender mingguan. | Pembatalan sesi menghapus slot. Tidak ada entity histori perubahan sesi personal. | [PersonalTasks](frontend/src/PersonalTasks.tsx), [PersonalSchedule](frontend/src/PersonalSchedule.tsx), [PersonalCalendar](frontend/src/PersonalCalendar.tsx), [SQL sesi](supabase/migrations/20261210130000_manage_personal_task_sessions.sql) |
| Asisten | Interpretasi chat, klarifikasi, draf interaktif, planner deterministik, konfirmasi simpan sesi tugas yang eligible. | Riwayat chat hanya pada state UI. Aktivitas ad hoc di hasil plan tidak otomatis menjadi tugas/agenda. Interpretasi AI bergantung provider, alur manual tersedia. | [PersonalAssistant](frontend/src/PersonalAssistant.tsx), [AssistantDraft](frontend/src/AssistantDraft.tsx), [assistant](backend/assistant.py), [daily_plan](backend/daily_plan.py) |
| Tim | Buat/gabung, roster, penugasan tipe sesi atau deadline-only, edit/batal/hapus bersyarat, catatan proyek, status/checklist, persetujuan sesi dan deadline, kalender, laporan absen dan opsi. | Kandidat anggota alternatif hanya informasi. Tidak ditemukan aksi transfer assignee, rotasi kode, keluar tim, kelola role atau hapus tim di router. | [TeamWorkspace](frontend/src/TeamWorkspace.tsx), [TeamRescheduling](frontend/src/TeamRescheduling.tsx), [teams.py](backend/teams.py), [TeamCalendar](frontend/src/TeamCalendar.tsx) |
| Dashboard, histori, inbox | Today menampilkan ringkasan tugas dan kalender, agenda berikutnya, navigasi tugas dan kalender. Inbox Tim untuk assignment, cancel dan pengajuan/keputusan. Ada histori proposal/deadline per tugas dan aksi baca satu/semua. | Inbox in-app. Tidak ditemukan transport push/email untuk notifikasi bisnis, atau audit log umum. Progres punya flag histori untuk pembatasan hapus. | [Today](frontend/src/Today.tsx), [TeamNotifications](frontend/src/TeamNotifications.tsx), [TeamDeadlineRequests](frontend/src/TeamDeadlineRequests.tsx), [notifications SQL](supabase/migrations/20261213100000_team_responsibility_notifications.sql) |
| Pendukung | Bantuan, tema, preferensi zona waktu Personal, pilihan tim terakhir, navigasi berbasis hash dan deep link kalender/tugas. | Preferensi menggunakan browser storage. | [HelpPage](frontend/src/HelpPage.tsx), [Settings](frontend/src/Settings.tsx), [preferences](frontend/src/preferences.ts), [personalTime](frontend/src/personalTime.ts), [TeamWorkspace](frontend/src/TeamWorkspace.tsx) |


## 4. Detailed Business Workflows

Semua jalur di bawah menggunakan bearer dan penanganan upstream pada §5 kecuali Auth langsung. Nama operasi dan tabel dalam setiap alur dapat digunakan sebagai lifeline atau node aktivitas.

### W1 — Authentication dan profil

- **Aktor, trigger, prasyarat.** Pengunjung mengirim formulir daftar/masuk. Email dan password dikirim ke Supabase Auth. Akun bersesi dapat mengisi nama profil.
- **Sukses.** `SignUpForm.signUp` memvalidasi input lalu memanggil `auth.signUp`. Login memakai `signInWithPassword`. Listener sesi membuka shell akun. Shell membaca `GET /api/profile`; bila belum ada, pengguna melengkapi nama lewat POST. Profil yang sudah ada dapat diubah lewat PATCH. Logout memakai `signOut({ scope: 'local' })` dan mengakhiri sesi UI.
- **Alternatif dan gagal.** Jika signup menghasilkan akun tanpa sesi, UI meminta konfirmasi email. Kesalahan Auth ditampilkan pada form. Nama wajib setelah trim, maksimum 100 karakter. `AccountSecurity` memakai client verifikasi terpisah untuk login ulang dengan password lama, mengecek user yang sama, lalu `updateUser`. Perubahan yang gagal tidak diberi status sukses.
- **Postcondition dan jejak.** State pengunjung → sesi → profil tersedia, atau keluar → pengunjung. Supabase Auth `auth.users`, `public.profiles`, API `get_profile/create_profile/update_profile`. [SignUpForm](frontend/src/SignUpForm.tsx), [App](frontend/src/main.tsx), [AccountSecurity](frontend/src/AccountSecurity.tsx), [Supabase client](frontend/src/supabase.ts), [profile API](backend/main.py#L472).

### W2 — Personal Task Lifecycle dan penjadwalan manual

- **Aktor, trigger, prasyarat.** Pemilik bersesi dengan profil membuka Tugas Personal, membuat, mengedit, mencari slot, menyelesaikan atau menghapus tugas.
- **Sukses.** POST menyimpan judul, prioritas, durasi per sesi, jumlah sesi dan deadline opsional. GET menghitung jumlah sesi tersimpan dan waktu pertama. Untuk penjadwalan, pilih rentang awal atau jendela harian, cari kandidat, tinjau, lalu POST jadwal. `search_schedule` dan `find_sessions` menyaring slot sibuk dan deadline. RPC mengunci tugas, memvalidasi seluruh sesi tersisa lalu menyisipkan slot atomik. Pengguna secara terpisah PATCH `completed` untuk selesai/buka kembali. DELETE menghapus tugas beserta sesi melalui FK.
- **Aturan, alternatif dan gagal.** Judul 1–200, durasi/jumlah bilangan bulat positif, prioritas low/medium/high, tanggal bertimezone. Insert/move sesi baru ditolak oleh trigger bila awal sudah lewat atau tugas telah selesai; durasi harus tepat, selesai sebelum/pada deadline, bebas overlap dan untuk multisession memakai hari lokal berbeda serta selesai dalam hari sesi. Tidak ada kandidat dapat menghasilkan usulan kosong. Jumlah tersimpan yang berubah memicu konflik. Pengulangan interval yang sudah disimpan dapat menghasilkan `already_saved`. Edit lewat RPC hanya ketika tidak ada slot. Mutasi konflik tidak menyimpan slot sebagian.
- **Postcondition dan jejak.** Tugas dapat memiliki 0..N slot dan boolean selesai yang independen dari hitungan slot. `personal_tasks`, `calendar_slots`. [UI tugas](frontend/src/PersonalTasks.tsx), [TaskTimeSearch](frontend/src/TaskTimeSearch.tsx), [PersonalTaskDeletion](frontend/src/PersonalTaskDeletion.tsx), [API](backend/main.py#L547), [find_sessions](backend/scheduling.py#L105), [save/validate](supabase/migrations/20261210130000_manage_personal_task_sessions.sql), [edit](supabase/migrations/20261213110000_edit_personal_task_and_read_team_inbox.sql), [trigger waktu](supabase/migrations/20261212100000_personal_future_slots_and_completion.sql).

### W3 — Personal Agenda Management

- **Aktor, trigger, prasyarat.** Pemilik bersesi membuka kalender dan menambah, mengedit atau menghapus agenda tetap.
- **Sukses.** `PersonalCalendar` membaca kalender minggu berdasarkan tanggal dan zona. Form mengirim judul, awal, akhir ke POST/PATCH `/api/fixed-agenda`; DELETE memakai ID agenda. API menulis jenis `fixed_agenda`, lalu UI memuat kalender kembali.
- **Aturan, alternatif dan gagal.** Judul 1–200, akhir setelah awal, finite di SQL. Benturan dengan jenis slot apa pun untuk pemilik yang sama menghasilkan 409. Agenda tak ditemukan atau tak terlihat menghasilkan 404 untuk mutasi. RLS membatasi perubahan ke agenda tetap milik sendiri. Kalender juga menampilkan waktu dari jadwal Personal dan Tim.
- **Postcondition dan jejak.** Slot tunggal ditambah/diubah/dihapus dan memengaruhi pencarian jadwal. `calendar_slots`. [PersonalCalendar](frontend/src/PersonalCalendar.tsx), [calendar API](backend/main.py#L840), [slot/RLS](supabase/migrations/20261209090000_create_calendar_slots.sql), [agenda edit/delete](supabase/migrations/20261213120000_manage_fixed_agenda.sql).

### W4 — AI-Assisted Personal Scheduling

- **Aktor, trigger, prasyarat.** Pengguna bersesi mengirim prompt di Asisten. Parsing bebas memerlukan provider yang terkonfigurasi.
- **Sukses.** UI POST pesan dan konteks draf ke `/api/personal-assistant`. `interpret_request` atau `interpret_follow_up` mengekstrak intent. API membaca tugas aktif dan slot pemilik, mencocokkan aktivitas, menyusun `DayDraft`, meminta konfirmasi atau informasi yang kurang. Pengguna dapat mengedit draf dan POST `/plan`. `build_assistant_day_plan` menggabungkan aktivitas, batas waktu dan blok yang sudah tersimpan. `plan_day` memutuskan slot/defer secara deterministik. Untuk item eligible, konfirmasi UI memanggil jalur simpan tugas W2.
- **Alternatif dan gagal.** Ambiguitas dapat memunculkan pilihan tugas, pertanyaan jam/durasi atau konfirmasi estimasi. Planner menampilkan aktivitas tertunda dan rekomendasi saat batas waktu, overlap atau prasyarat menghalangi penempatan. Input chat 1?2000 karakter. Endpoint plan memerlukan satu tanggal, nama aktivitas unik dan durasi positif bila diisi. Rate limit provider dapat menghasilkan 429 dan kegagalan provider 503. Pengguna tetap bisa memakai pencarian manual W2. Konflik setelah preview ditangani ketika simpan, dengan slot lama tetap berlaku. Draf dan saran belum menjadi perubahan database.
- **Postcondition dan jejak.** Draf/plan berada di UI, hanya konfirmasi simpan yang menghasilkan slot. `personal_tasks`, `calendar_slots`. [PersonalAssistant](frontend/src/PersonalAssistant.tsx), [AssistantDraft](frontend/src/AssistantDraft.tsx), [main planner](backend/main.py#L1102), [chat handler](backend/main.py#L1593), [assistant.py](backend/assistant.py), [plan_day](backend/daily_plan.py#L118).

### W5 — Personal Session Rescheduling

- **Aktor, trigger, prasyarat.** Pemilik membuka pengelolaan jadwal tugas dengan sesi tersimpan.
- **Sukses.** GET jadwal mengambil snapshot interval tiap sesi. Untuk pindah, UI mencari pengganti dengan snapshot dan window, mengecualikan sesi lama dari perhitungan sibuk. Konfirmasi POST move membawa snapshot dan interval baru. RPC mengunci tugas, membandingkan snapshot, memvalidasi interval dan memperbarui slot yang sama. Untuk batal, POST cancel membawa snapshot dan RPC menghapus baris sesi. Server mengembalikan jumlah tersisa dan awal sesi pertama.
- **Aturan dan gagal.** 404 untuk tugas/sesi hilang, 409 bila snapshot berubah atau waktu bentrok, 422 untuk window/interval yang tidak valid. SQL menguji durasi, deadline, tanggal lokal yang tersedia, exclusion serta trigger untuk awal baru. Konflik move membatalkan update. Sesi yang hilang dapat diisi kembali lewat W2.
- **Postcondition dan jejak.** ID slot tetap pada move. Cancel mengurangi hitungan sesi tanpa menghapus tugas atau mengubah target sesi. `personal_tasks`, `calendar_slots`. [PersonalSchedule](frontend/src/PersonalSchedule.tsx), [schedule API](backend/main.py#L771), [change_personal_task_session](supabase/migrations/20261210130000_manage_personal_task_sessions.sql#L124).

### W6 — Team and Membership Management

- **Aktor, trigger, prasyarat.** Pengguna bersesi dengan profil membuat tim atau memasukkan kode undangan. Anggota/ketua memilih tim untuk membaca detail.
- **Sukses.** POST create membuat `teams` dan membership `leader` atomik. Ketua melihat kode. POST join menormalisasi kode dan menyisipkan membership `member`. GET list dan detail membuka roster, tugas dan konteks role; pilihan UI disimpan lokal. Ketua dapat POST note untuk menyimpan catatan proyek.
- **Aturan dan gagal.** Nama 1–100, kode 12 hex, catatan maksimum 4000. Kode salah tidak memberi akses. Join yang sudah terdaftar mempertahankan membership. Detail tim lain dapat menghasilkan 403. PK membership menghindari duplikasi dan indeks parsial membatasi satu ketua.
- **Postcondition dan jejak.** Tim memiliki membership, role berlaku per tim. `teams`, `team_members`, `profiles`. [TeamWorkspace](frontend/src/TeamWorkspace.tsx), [team_router](backend/teams.py#L160), [rangkai_team_create/join](supabase/migrations/20261210140000_team_approval.sql#L98), [rangkai_team_note](supabase/migrations/20261210150000_team_work_progress.sql#L43).

### W7 — Team Task Assignment dan pengelolaan tugas

- **Aktor, trigger, prasyarat.** Ketua memilih assignee dari roster dan mengirim tugas; target boleh ketua sendiri.
- **Sukses.** POST tugas membawa UUID request, judul, prioritas, deadline dan durasi opsional. `rangkai_team_assign` mengecek role/roster lalu menyimpan receipt dan tugas. Tugas mulai `not_started` dan tanpa slot. Durasi null berarti deadline-only. Ketua dapat mengedit judul/deskripsi, yang juga menyinkronkan judul slot. Ketua dapat membatalkan tugas aktif atau menghapus tugas yang masih memenuhi syarat.
- **Aturan, alternatif dan gagal.** Judul 1–200, deskripsi ≤2000, deadline finite, durasi jika ada harus positif. Retry identik mengembalikan ID lama. Payload beda atau receipt tugas terhapus menghasilkan 409. Delete ditolak jika dibatalkan, punya slot/versi jadwal, histori proposal/deadline atau progres. Cancel menolak tugas done, menandai metadata pembatalan, membatalkan proposal pending, menghapus slot masa depan, menyelesaikan dampak laporan dan dapat menutup request deadline. Tugas cancel tetap terekam.
- **Postcondition dan jejak.** Tugas aktif, diedit, dibatalkan atau terhapus. `team_tasks`, `team_members`, `team_task_assignment_receipts`, `calendar_slots`, proposal, deadline, dampak dan inbox. [TeamTaskManagement](frontend/src/TeamTaskManagement.tsx), [TeamWorkspace](frontend/src/TeamWorkspace.tsx), [router](backend/teams.py#L160), [assign final](supabase/migrations/20261214100000_allow_team_leader_self_assignment.sql), [cancel/edit](supabase/migrations/20261211140000_cancel_team_tasks.sql), [delete final](supabase/migrations/20261211150000_team_deadline_extensions.sql#L153).

### W8 — Team Task Progress Management

- **Aktor, trigger, prasyarat.** Ketua atau assignee mengubah status/checklist tugas di tim. Baris harus ada dan tidak dibatalkan.
- **Sukses.** POST status atau tambah/ubah/hapus checklist. Router memeriksa editor, RPC mengunci tugas dan menyimpan perubahan. Trigger menyimpan `has_progress_history` untuk melindungi dari penghapusan. Perubahan menjadi done dapat menutup permintaan deadline yang pending.
- **Aturan dan gagal.** Status memakai `not_started`, `in_progress`, `done`. Checklist berjudul 1–200, patch butuh judul atau boolean completed. Item dicek dalam scope task. 403 untuk editor yang salah, 404 untuk task/item hilang, 409 untuk tugas cancel. Status kerja, checklist dan keputusan proposal adalah dimensi terpisah.
- **Postcondition dan jejak.** Progres/checklist terlihat dalam detail tim, flag histori dapat menetap. `team_tasks`, `team_task_checklist`, `team_deadline_requests`. [TeamProgress](frontend/src/TeamProgress.tsx), [router](backend/teams.py#L160), [status/checklist](supabase/migrations/20261210150000_team_work_progress.sql), [trigger histori](supabase/migrations/20261211120000_manage_team_tasks.sql), [lock final](supabase/migrations/20261211140000_cancel_team_tasks.sql#L252).

### W9 — Team Session Proposal and Approval

- **Aktor, trigger, prasyarat.** Assignee tugas berdurasi mengusulkan slot awal atau pengganti. Ketua memutuskan proposal timnya.
- **Sukses.** POST proposal berisi awal, versi jadwal opsional, dan request ID opsional. RPC menghitung akhir dari durasi dan menyimpan snapshot slot lama/versi, status pending. Ketua meninjau lalu POST decision. SQL mengunci tugas dan proposal, menguji ulang ketersediaan dan snapshot. Approve menyisipkan atau memindahkan satu slot assignee, menaikkan versi dan dapat menyelesaikan impact terkait.
- **Alternatif dan gagal.** Rejection menyimpan rejected tanpa mengganti slot. Benturan pada keputusan dapat disimpan sebagai outcome conflict. Proposal ganda, versi stale, waktu sama, deadline terlewati, scope atau status tugas yang tidak cocok dapat ditolak. Indeks membatasi satu pending per task. Cancel task dapat membuat proposal cancelled. Retry dengan request ID melewati receipt.
- **Postcondition dan jejak.** Pending → approved/rejected/conflict/cancelled. Kalender berubah pada approval yang berhasil, proposal tersimpan sebagai histori dan trigger memasukkan inbox. `team_tasks`, `team_schedule_proposals`, `calendar_slots`, `team_unavailability_tasks`, `team_submission_receipts`, `team_notifications`. [TeamWorkspace](frontend/src/TeamWorkspace.tsx), [router](backend/teams.py#L160), [propose/decide final](supabase/migrations/20261211140000_cancel_team_tasks.sql#L31), [submit_once](supabase/migrations/20261212110000_team_approval_notifications.sql#L77).

### W10 — Team Unavailability and Replacement

- **Aktor, trigger, prasyarat.** Anggota tim melaporkan satu sesi tugas miliknya atau rentang ketidaktersediaan; reporter/assignee dan ketua dapat meninjau opsi sesuai scope.
- **Sukses.** Preview impact menerima task ID atau pasangan waktu. UI meninjau dampak dan token review sebelum POST report dengan request ID. SQL menyimpan laporan, relasi task/versi terdampak dan kaitan proposal yang relevan. Options menerima jendela pencarian, memanggil `rangkai_team_report_options` lalu `replacement_plan`. SQL menghitung gap dari kalender/blok absen, durasi, deadline dan alokasi bersama. UI menampilkan kandidat, konflik antarpenempatan, pencarian terbatas dan kandidat anggota alternatif. Assignee mengirim pilihan via W9.
- **Alternatif dan gagal.** Range maksimum 31 hari, note maksimum 300, review hash harus cocok dengan dampak terkini. Laporan per tugas memerlukan slot komit yang belum dilaporkan pada versi itu. Laporan range dapat mencatat proposal pending yang terdampak, walau belum ada slot komit. Range yang sudah berakhir, dampak stale, atau tidak ada dampak baru dapat ditolak. Opsi dapat kosong atau menunjukkan tidak tersedia/bersaing. Ringkasan Groq opsional meringkas fakta yang sudah dihitung, dengan fallback lokal bila provider gagal. Melapor atau mencari opsi sendiri tidak memindah slot dan tidak mengganti assignee.
- **Postcondition dan jejak.** Laporan dan impact per schedule version; impact dapat resolved setelah approval/cancel. `team_unavailability`, `team_unavailability_tasks`, `team_unavailability_proposals`, `team_tasks`, `team_schedule_proposals`, `calendar_slots`, `team_members`. [TeamRescheduling](frontend/src/TeamRescheduling.tsx), [team_rescheduling.py](backend/team_rescheduling.py), [impact/report](supabase/migrations/20261211100000_team_unavailability.sql), [impact final](supabase/migrations/20261211140000_cancel_team_tasks.sql#L133), [joint search final](supabase/migrations/20261211160000_team_joint_allocation.sql).

### W11 — Team Deadline Extension

- **Aktor, trigger, prasyarat.** Assignee meminta perpanjangan untuk tugas deadline-only yang belum done atau cancel. Ketua memutuskan.
- **Sukses.** POST request berisi tanggal lebih akhir dan alasan, opsional request ID. SQL mengunci tugas, menyimpan `old_due_at` dan request pending. POST decision oleh ketua memeriksa ulang kelayakan/snapshot. Approve mengubah `due_at`, reject mempertahankannya. Detail yang baru menampilkan histori.
- **Aturan, alternatif dan gagal.** Alasan trim 1–300, batas akhir harus finite dan lebih akhir dari deadline lama. Hanya satu pending. Request sama dapat dikenali sebagai retry. Request stale dapat closed dengan `deadline_changed`; tugas done/batal dapat menutup pending dengan `task_inactive`. Keputusan ulang yang berlawanan atau request pending berbeda dapat menghasilkan 409.
- **Postcondition dan jejak.** `pending → approved/rejected/closed` dengan metadata keputusan dan event inbox. `team_deadline_requests`, `team_tasks`, `team_notifications`, `team_submission_receipts`. [TeamDeadlineRequests](frontend/src/TeamDeadlineRequests.tsx), [router](backend/teams.py#L160), [deadline SQL](supabase/migrations/20261211150000_team_deadline_extensions.sql).

### W12 — Dashboard, kalender, inbox dan histori

- **Aktor, trigger, prasyarat.** Pengguna bersesi membuka Today, Kalender, inbox atau detail tim yang dapat diakses.
- **Sukses.** Today mengambil status tugas, kalender dan agenda berikutnya. Kalender Personal memuat slot pada jendela lokal mingguan. Kalender Tim memakai slot pada detail tim. Trigger memberi event assignment/cancel kepada assignee, pengajuan pending kepada ketua, dan outcome kepada pengaju. Saat cancel tugas sudah menghasilkan event tersendiri, trigger menekan event proposal cancelled dan deadline closed terkait. GET inbox menampilkan item dan unread count. Klik event menautkan detail tugas/histori. POST read satu atau semua mengisi `read_at`.
- **Alternatif dan gagal.** Data kosong mempunyai state tersendiri. Kegagalan load dapat ditampilkan per bagian. Aksi read dibatasi penerima. Proposal/permintaan yang sudah diputus terlihat di histori, sepanjang entity sumber masih tersedia.
- **Postcondition dan jejak.** Pembacaan kalender dan detail tidak mengubah jadwal. Read mengubah unread menjadi read. `calendar_slots`, `personal_tasks`, `team_tasks`, `team_schedule_proposals`, `team_deadline_requests`, `team_notifications`. [Today](frontend/src/Today.tsx), [TeamCalendar](frontend/src/TeamCalendar.tsx), [TeamNotifications](frontend/src/TeamNotifications.tsx), [inbox RPC](supabase/migrations/20261212110000_team_approval_notifications.sql#L116), [trigger final](supabase/migrations/20261213100000_team_responsibility_notifications.sql), [read-all](supabase/migrations/20261213110000_edit_personal_task_and_read_team_inbox.sql#L39).


## 5. API Inventory
Prefix ditulis relatif di tabel. Endpoint menggunakan JSON bila membawa body. Tanpa keterangan, respons sukses 200. Path parameter ID adalah UUID. W merujuk §4. Seluruh endpoint kecuali health membutuhkan bearer. Penanganan umum meliputi 401 sesi tidak tersedia/ditolak, 403 otorisasi, 404 resource tidak terlihat/hilang, 409 konflik bisnis/overlap, 422 validasi schema/aturan, serta kegagalan upstream atau respons tidak valid. Rate limit provider dapat menimbulkan 429. API juga memetakan kegagalan upstream antara lain ke 502/503. Pemetaan bergantung jalur di `request_supabase` dan handler individual. [request_supabase](backend/main.py#L300), [teams.py](backend/teams.py#L160).

| Method dan path | Akses | Input utama → hasil | Validasi/kondisi | Alur |
| --- | --- | --- | --- | --- |
| GET /health | Publik | Tanpa input → status ok | Health proses | Arsitektur |
| GET /api/profile | Pemilik | → Profile atau null | RLS identitas | W1 |
| POST /api/profile | Pemilik | display_name → Profile 201 | Nama trim 1–100 | W1 |
| PATCH /api/profile | Pemilik | display_name → Profile | Profil harus ada | W1 |
| GET /api/personal-tasks | Pemilik | → PersonalTaskStatus[] | Slot milik sendiri | W2/W12 |
| POST /api/personal-tasks | Pemilik | PersonalTaskInput → PersonalTask 201 | Judul, durasi, sesi, prioritas | W2 |
| PATCH /api/personal-tasks/{task_id} | Pemilik | PersonalTaskInput → PersonalTask | Konflik bila sudah punya slot | W2 |
| PATCH /api/personal-tasks/{task_id}/completion | Pemilik | completed → PersonalTask | Bool strict | W2 |
| DELETE /api/personal-tasks/{task_id} | Pemilik | ID → 204 | Scope owner, cascade | W2 |
| GET /api/personal-tasks/{task_id}/slot-suggestion | Pemilik | earliest_start, latest_start, time_zone → SlotSuggestion | Satu sesi, waktu berurutan | W2 |
| POST /api/personal-tasks/{task_id}/slot-suggestion | Pemilik | DailyWindow → SlotSuggestion | Window valid, masih ada sesi kurang | W2 |
| GET /api/personal-tasks/{task_id}/schedule | Pemilik | → ScheduledTaskSlot[] | Tugas harus terlihat | W2/W5 |
| POST /api/personal-tasks/{task_id}/schedule | Pemilik | slots[], time_zone → SavedSchedule | Atomik, idempoten untuk interval yang tersimpan | W2/W4 |
| POST /api/personal-tasks/{task_id}/schedule/{session_id}/slot-suggestion | Pemilik | current, window → SlotSuggestion | Snapshot cocok, window valid | W5 |
| POST /api/personal-tasks/{task_id}/schedule/{session_id}/move | Pemilik | current, replacement, time_zone → ChangedSchedule | 409 stale/bentrok | W5 |
| POST /api/personal-tasks/{task_id}/schedule/{session_id}/cancel | Pemilik | current → ChangedSchedule | 404 sesi hilang, 409 stale | W5 |
| GET /api/fixed-agenda | Pemilik | week_start, time_zone → FixedAgenda[] | Window minggu lokal | W3 |
| POST /api/fixed-agenda | Pemilik | FixedAgendaInput → FixedAgenda 201 | Waktu terurut dan bebas bentrok | W3 |
| PATCH /api/fixed-agenda/{agenda_id} | Pemilik | FixedAgendaInput → FixedAgenda | Scope fixed_agenda, overlap 409 | W3 |
| DELETE /api/fixed-agenda/{agenda_id} | Pemilik | ID → 204 | Scope fixed_agenda | W3 |
| GET /api/personal-calendar | Pemilik | week_start, time_zone → CalendarEntry[] | Window minggu lokal | W3/W12 |
| GET /api/personal-calendar/next | Pemilik | → FixedAgenda atau null | Agenda tetap berikutnya | W12 |
| POST /api/personal-assistant | Pemilik | AssistantInput → AssistantReply | Input/schema, klarifikasi, provider | W4 |
| POST /api/personal-assistant/plan | Pemilik | DayDraft → AssistantReply | Validasi dan kalkulasi draf | W4 |

Untuk tabel berikut, tambahkan prefix `/api/teams`. `T = /{team_id}` dan `K = /{team_id}/tasks/{task_id}`. Kolom RPC menuliskan suffix aktual setelah `rangkai_team_`. Endpoint yang merespons TeamDetail membaca ulang RPC detail.

| Method dan path relatif | Akses | Input → hasil | RPC dan aturan tambahan | Alur |
| --- | --- | --- | --- | --- |
| GET (root) | Akun | → TeamSummary[] | list, membership sendiri | W6 |
| POST (root) | Akun | name → TeamDetail | create, nama 1–100 | W6 |
| POST /join | Akun | code → TeamDetail | join, 12 hex dan harus valid | W6 |
| GET T | Anggota/ketua | → TeamDetail | detail, scope membership | W6/W12 |
| POST T/note | Ketua | note → 204 | note, ≤4000 | W6 |
| POST T/tasks | Ketua | CreateTask → UUID | assign, roster dan receipt | W7 |
| POST K/edit | Ketua | title, description → 204 | edit_task, tugas aktif terhadap pembatalan | W7 |
| POST K/delete | Ketua | → 204 | delete_task, tanpa histori/slot tertentu | W7 |
| POST K/cancel | Ketua | → TeamDetail | cancel_task, done ditolak | W7 |
| POST K/status | Ketua/assignee | status → 204 | status, enum literal | W8 |
| POST K/checklist | Ketua/assignee | title → 204 | checklist | W8 |
| POST K/checklist/{item_id} | Ketua/assignee | title dan/atau completed → 204 | checklist, setidaknya satu field | W8 |
| POST K/checklist/{item_id}/delete | Ketua/assignee | → 204 | checklist, remove | W8 |
| POST K/proposals | Assignee | starts_at, version?, request_id? → UUID | propose/submit_once, hanya tugas sesi | W9 |
| POST T/proposals/{proposal_id}/decision | Ketua | approve → approved/rejected/conflict | decide, revalidasi slot | W9 |
| POST T/unavailability/preview | Anggota/ketua | ReportInput → JSON dampak dan review | impact, task atau range | W10 |
| POST T/unavailability | Anggota/ketua | SaveReport → UUID | report, review terbaru, deduplikasi | W10 |
| POST T/unavailability/{report_id}/options | Ketua/assignee | ReplacementWindow → ReplacementPlan | report_options, laporan aktif | W10 |
| POST K/deadline-requests | Assignee | proposed_due_at, reason, request_id? → TeamDetail | request_deadline/submit_once, deadline-only | W11 |
| POST T/deadline-requests/{request_id}/decision | Ketua | approve → TeamDetail | decide_deadline, scope task/tim | W11 |
| GET /notifications | Penerima | → TeamInbox | notifications, penerima sendiri | W12 |
| POST /notifications/{notification_id}/read | Penerima | → datetime | read_notification, scope penerima | W12 |
| POST /notifications/read-all | Penerima | → TeamInbox | read_all_notifications | W12 |

Integrasi Auth berada langsung pada Supabase JS: `signUp`, `signInWithPassword`, `onAuthStateChange`, `signOut` dan `updateUser`. Tidak ada path FastAPI khusus untuk login/password. Inventaris mencakup route bisnis eksplisit di source. [SignUpForm](frontend/src/SignUpForm.tsx), [App](frontend/src/main.tsx), [supabase.ts](frontend/src/supabase.ts).


## 6. Class and Domain Model

### Model konseptual untuk UML

- **Akun dan Profil.** Akun Supabase dapat memiliki 0..1 profil aplikasi. Profil memiliki 0..N tugas Personal, slot kalender dan membership.
- **Tugas Personal dan slot.** Tugas memiliki 0..N slot sesi, dengan target jumlah sesi pada tugas. Agenda tetap adalah varian slot tanpa referensi task. Slot tim terhubung ke satu tugas tim dan kalender assignee.
- **Tim, Membership dan Tugas Tim.** Profil dan Tim berelasi N:M melalui membership. Setiap assignment mengacu tepat pada satu membership di tim itu. Tim dapat punya 0..N tugas. Satu tugas dapat punya 0..1 slot aktif yang dikomit, 0..N proposal, request deadline dan checklist.
- **Laporan dan notifikasi.** Membership reporter dapat punya 0..N laporan. Report–Task ditautkan per versi jadwal, dan Report–Proposal memakai tabel asosiasi. Notifikasi mengacu pada tugas dan membership penerima. `source_id` adalah identitas event lintas jenis tanpa FK polimorfik.
- **Draf dan rencana.** Draf berisi aktivitas, batas waktu, pertanyaan atau estimasi. Planner menyusun kumpulan aktivitas terjadwal/tertunda. Elemen ini merupakan model API/komputasi, tanpa tabel draf atau chat. Multiplicity database mengacu pada §7.

### Kode dan tanggung jawab

| Modul aktual | Operasi relevan |
| --- | --- |
| [main.py](backend/main.py) | `session_token`, `request_supabase`, `search_schedule`, `suggest_missing_task_sessions`, `change_saved_session`, `build_assistant_day_plan`, `continue_assistant_day`, handler §5. |
| [scheduling.py](backend/scheduling.py) | `valid_zone`, `wall_datetime`, `day_boundary`, `next_local_hour`, `find_sessions`. |
| [daily_plan.py](backend/daily_plan.py) | `plan_day`, `fit_jobs`, `with_prerequisites`; data internal `Job`. |
| [assistant.py](backend/assistant.py) | `interpret_request`, `interpret_follow_up`, `request_intent`, `resolve_dates`; model intent/draf dan exception provider. |
| [teams.py](backend/teams.py) | Factory `team_router` dengan helper `rpc`, `detail`, `require_leader`, `require_task_editor`, `write_checklist`. |
| [team_rescheduling.py](backend/team_rescheduling.py) | `replacement_plan`, `summarize_replacements`, `valid_bounds`. |
| [upstream.py](backend/upstream.py) | `send_upstream` untuk transport. |
| Frontend React | Komponen fungsi dan tipe TypeScript. Representasi utama ada pada [PersonalTasks](frontend/src/PersonalTasks.tsx), [PersonalCalendar](frontend/src/PersonalCalendar.tsx), [PersonalAssistant](frontend/src/PersonalAssistant.tsx), [AssistantDraft](frontend/src/AssistantDraft.tsx), [TeamWorkspace](frontend/src/TeamWorkspace.tsx), [TeamRescheduling](frontend/src/TeamRescheduling.tsx), [TeamNotifications](frontend/src/TeamNotifications.tsx). |

### Definisi class aktual

Atribut yang diwarisi mengikuti class dasar. Tipe ditulis seperti deklarasi Python. Method yang ditampilkan berasal dari badan class, sedangkan operasi modul ada pada tabel sebelumnya.

#### main.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [SupabaseReadError](backend/main.py#L96) (HTTPException) | ? | `__init__` |
| [Profile](backend/main.py#L102) (BaseModel) | `display_name: str` | ? |
| [ProfileIdentity](backend/main.py#L106) (BaseModel) | `id: UUID` | ? |
| [ProfileInput](backend/main.py#L110) (BaseModel) | `display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]` | ? |
| [PersonalTaskInput](backend/main.py#L118) (BaseModel) | `title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]`, `duration_minutes: Annotated[int, Field(strict=True, gt=0, le=2147483647)]`, `due_at: AwareDatetime \| None`, `session_count: Annotated[int, Field(strict=True, gt=0, le=2147483647)]`, `priority: Literal['low', 'medium', 'high']` | ? |
| [PersonalTask](backend/main.py#L130) (PersonalTaskInput) | `id: UUID`, `completed: bool` | ? |
| [PersonalTaskEditRPC](backend/main.py#L135) (BaseModel) | `p_task_id: UUID`, `p_title: str`, `p_duration_minutes: int`, `p_due_at: AwareDatetime \| None`, `p_priority: Priority`, `p_session_count: int` | ? |
| [PersonalTaskCompletion](backend/main.py#L144) (BaseModel) | `completed: Annotated[bool, Field(strict=True)]` | ? |
| [PersonalTaskStatus](backend/main.py#L149) (PersonalTask) | `scheduled_sessions: int`, `first_scheduled_at: AwareDatetime \| None` | ? |
| [FixedAgendaInput](backend/main.py#L154) (BaseModel) | `title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]`, `starts_at: AwareDatetime`, `ends_at: AwareDatetime` | `validate_time_order` |
| [FixedAgenda](backend/main.py#L170) (FixedAgendaInput) | `id: UUID` | ? |
| [CalendarEntry](backend/main.py#L174) (FixedAgenda) | `kind: Literal['fixed_agenda', 'personal_task', 'team_task']`, `priority: Priority \| None` | ? |
| [ScheduleSaveInput](backend/main.py#L179) (BaseModel) | `slots: Annotated[list[TimeSlot], Field(min_length=1)]`, `time_zone: TimeZoneName` | ? |
| [ScheduleSaveRPC](backend/main.py#L185) (BaseModel) | `p_task_id: UUID`, `p_slots: list[TimeSlot]`, `p_time_zone: str \| None` | ? |
| [SavedSchedule](backend/main.py#L191) (BaseModel) | `already_saved: bool`, `starts_at: AwareDatetime`, `session_count: int` | ? |
| [SuggestionTask](backend/main.py#L197) (BaseModel) | `id: UUID`, `title: str` | ? |
| [BusySlot](backend/main.py#L202) (TimeSlot) | `id: UUID` | ? |
| [SlotSuggestion](backend/main.py#L206) (BaseModel) | `task: SuggestionTask \| None`, `slot: TimeSlot \| None`, `slots: list[TimeSlot]`, `requested_sessions: int`, `missing_sessions: int`, `message: str \| None`, `notice: str \| None`, `time_zone: str` | ? |
| [ScheduledTaskSlot](backend/main.py#L217) (TimeSlot) | `id: UUID`, `personal_task_id: UUID` | ? |
| [ZonedStartWindow](backend/main.py#L222) (StartWindow) | `time_zone: TimeZoneName` | ? |
| [ReplacementSearch](backend/main.py#L227) (BaseModel) | `current: TimeSlot`, `window: ZonedStartWindow \| DailyWindow` | ? |
| [SessionSnapshot](backend/main.py#L232) (BaseModel) | `current: TimeSlot` | ? |
| [MoveSessionInput](backend/main.py#L236) (SessionSnapshot) | `replacement: TimeSlot`, `time_zone: TimeZoneName` | ? |
| [ChangeSessionRPC](backend/main.py#L241) (BaseModel) | `p_task_id: UUID`, `p_session_id: UUID`, `p_current: TimeSlot`, `p_replacement: TimeSlot \| None`, `p_time_zone: TimeZoneName` | ? |
| [ChangedSchedule](backend/main.py#L249) (BaseModel) | `session: ScheduledTaskSlot \| None`, `scheduled_sessions: int`, `first_scheduled_at: AwareDatetime \| None` | ? |
| [AssistantInput](backend/main.py#L940) (BaseModel) | `message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]`, `draft: DayDraft \| None`, `time_zone: TimeZoneName`, `draft_only: bool` | ? |
| [AssistantReply](backend/main.py#L948) (BaseModel) | `message: str \| None`, `suggestion: SlotSuggestion \| None`, `daily_plan: DailyPlan \| None`, `draft: DayDraft \| None` | ? |

#### scheduling.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [TimeSlot](backend/scheduling.py#L58) (BaseModel) | `starts_at: AwareDatetime`, `ends_at: AwareDatetime` | ? |
| [StartWindow](backend/scheduling.py#L63) (BaseModel) | `earliest_start: AwareDatetime`, `latest_start: AwareDatetime` | ? |
| [DailyWindow](backend/scheduling.py#L68) (BaseModel) | `start_date: date`, `end_date: date`, `available_from: time`, `available_until: time`, `time_zone: TimeZoneName`, `start_only: bool` | `validate_window`, `intervals` |

#### daily_plan.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [DailyActivityInput](backend/daily_plan.py#L28) (BaseModel) | `title: str`, `kind: Kind`, `priority: Priority \| None`, `duration_minutes: int \| None`, `starts_at: str \| None`, `ends_at: str \| None`, `available_from: str \| None`, `available_until: str \| None`, `deadline: str \| None`, `after: str \| None`, `before: str \| None`, `preferred_from: str \| None`, `availability_source: Literal['activity', 'general'] \| None` | `with_activity_hours` |
| [PlannedActivity](backend/daily_plan.py#L51) (TimeSlot) | `is_saved: bool`, `title: str`, `kind: Kind`, `deadline: datetime \| None`, `priority: Priority \| None`, `duration_source: DurationSource \| None`, `task_id: UUID \| None`, `can_save: bool`, `has_time_constraint: bool` | ? |
| [DeferredActivity](backend/daily_plan.py#L63) (BaseModel) | `deadline: datetime \| None`, `overdue: bool`, `title: str`, `reason: str`, `duration_unknown: bool`, `priority: Priority \| None` | ? |
| [Recommendation](backend/daily_plan.py#L72) (BaseModel) | `title: str`, `reason: str` | ? |
| [DailyPlan](backend/daily_plan.py#L77) (BaseModel) | `date: date`, `time_zone: str`, `scheduled: list[PlannedActivity]`, `deferred: list[DeferredActivity]`, `assumptions: list[str]`, `decision: str \| None`, `recommendation: Recommendation \| None`, `next_step: str \| None` | ? |
| [PlanNeedsInput](backend/daily_plan.py#L88) (ValueError) | ? | ? |
| [Job](backend/daily_plan.py#L93) () | `title: str`, `kind: Kind`, `duration: timedelta`, `earliest: datetime`, `latest_end: datetime`, `deadline: datetime \| None`, `rank: int`, `overdue: bool`, `priority: Priority \| None`, `preferred_start: datetime \| None` | ? |

#### assistant.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [ScheduleIntent](backend/assistant.py#L113) (BaseModel) | `intent: Literal['schedule', 'clarify', 'daily_plan']`, `ambiguity: Literal['task', 'date', 'time', 'duration', 'request', 'break'] \| None`, `task_title: str \| None`, `date_kind: Literal['today', 'tomorrow', 'day_after_tomorrow', 'this_week', 'next_week', 'explicit'] \| None`, `start_date: str \| None`, `end_date: str \| None`, `available_from: str \| None`, `available_until: str \| None`, `time_bounds: Literal['availability', 'start_range'] \| None`, `duration_minutes: int \| None`, `session_count: int \| None`, `daily_activities: list[DailyActivityInput] \| None`, `wants_break: bool \| None`, `break_minutes: int \| None`, `daily_dates: list[str] \| None` | ? |
| [AssistantUnavailable](backend/assistant.py#L133) (Exception) | ? | `__init__` |
| [PostponedActivity](backend/assistant.py#L161) (BaseModel) | `title: str`, `date: date` | ? |
| [ClockQuestion](backend/assistant.py#L171) (BaseModel) | `field: ClockField \| None`, `choices: Annotated[list[time], Field(min_length=1, max_length=2)]` | `local_choices` |
| [TaskChoice](backend/assistant.py#L185) (BaseModel) | `activity_title: str`, `options: list[UUID]` | ? |
| [PendingEstimate](backend/assistant.py#L191) (BaseModel) | `minutes: int`, `options: list[str]` | ? |
| [DayDraft](backend/assistant.py#L197) (BaseModel) | `date: date`, `date_choices: list[date]`, `needs_date_choice: bool`, `time_zone: TimeZoneName`, `time_zone_explicit: bool`, `available_from: time \| None`, `available_until: time \| None`, `activities: list[DailyActivityInput]`, `postponed: list[PostponedActivity]`, `break_minutes: int \| None`, `wants_break: bool`, `date_assumed: bool`, `clock_question: ClockQuestion \| None`, `duration_questions: list[str]`, `pending_estimates: list[PendingEstimate]`, `unassigned_duration: int \| None`, `matched_tasks: dict[str, UUID]`, `task_choice: TaskChoice \| None`, `editable: bool` | `local_clock` |
| [DurationAnswer](backend/assistant.py#L228) (BaseModel) | `activity_title: str \| None`, `minutes: int` | ? |
| [FollowUpIntent](backend/assistant.py#L234) (BaseModel) | `action: Literal['revise', 'postpone', 'explain', 'clarify']`, `available_from: str \| None`, `available_until: str \| None`, `activity_title: str \| None`, `target_date_kind: Literal['tomorrow', 'explicit'] \| None`, `target_date: str \| None`, `new_activities: list[DailyActivityInput] \| None`, `break_minutes: int \| None`, `duration_answers: list[DurationAnswer] \| None`, `duration_reference: str \| None` | ? |

#### teams.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [TeamInput](backend/teams.py#L15) (BaseModel) | ? | ? |
| [CreateTeam](backend/teams.py#L19) (TeamInput) | `name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]` | ? |
| [JoinTeam](backend/teams.py#L23) (TeamInput) | `code: Annotated[str, StringConstraints(strip_whitespace=True, pattern='^[0-9a-fA-F]{12}$')]` | ? |
| [AssignTask](backend/teams.py#L31) (TeamInput) | `assignee_id: UUID`, `title: TaskTitle`, `duration_minutes: Annotated[int, Field(strict=True, gt=0, le=2147483647)] \| None`, `due_at: AwareDatetime`, `priority: Literal['low', 'medium', 'high']` | ? |
| [CreateTask](backend/teams.py#L39) (AssignTask) | `request_id: UUID` | ? |
| [EditTask](backend/teams.py#L43) (TeamInput) | `title: TaskTitle`, `description: TaskDescription` | ? |
| [ProposeTime](backend/teams.py#L48) (TeamInput) | `starts_at: AwareDatetime`, `version: Annotated[int, Field(strict=True, ge=0)] \| None`, `request_id: UUID \| None` | ? |
| [DecideProposal](backend/teams.py#L54) (TeamInput) | `approve: Annotated[bool, Field(strict=True)]` | ? |
| [RequestDeadline](backend/teams.py#L58) (TeamInput) | `proposed_due_at: AwareDatetime`, `reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]`, `request_id: UUID \| None` | ? |
| [ProjectNote](backend/teams.py#L68) (TeamInput) | `note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]` | ? |
| [SetWorkStatus](backend/teams.py#L72) (TeamInput) | `status: WorkStatus` | ? |
| [AddChecklistItem](backend/teams.py#L76) (TeamInput) | `title: ChecklistTitle` | ? |
| [ChangeChecklistItem](backend/teams.py#L80) (TeamInput) | `title: ChecklistTitle \| None`, `completed: Annotated[bool, Field(strict=True)] \| None` | ? |
| [ChecklistItem](backend/teams.py#L85) (AddChecklistItem) | `id: UUID`, `completed: bool` | ? |
| [TeamSummary](backend/teams.py#L90) (BaseModel) | `id: UUID`, `name: str`, `role: Literal['leader', 'member']` | ? |
| [TeamProposal](backend/teams.py#L96) (TimeSlot) | `id: UUID`, `old_starts_at: AwareDatetime \| None`, `old_ends_at: AwareDatetime \| None`, `status: Literal['pending', 'approved', 'rejected', 'conflict', 'cancelled']`, `created_at: AwareDatetime`, `decided_at: AwareDatetime \| None`, `decided_by: UUID \| None` | ? |
| [TeamDeadlineRequest](backend/teams.py#L106) (BaseModel) | `id: UUID`, `old_due_at: AwareDatetime`, `proposed_due_at: AwareDatetime`, `reason: str \| None`, `status: Literal['pending', 'approved', 'rejected', 'closed']`, `closed_reason: Literal['task_inactive', 'deadline_changed'] \| None`, `created_at: AwareDatetime`, `decided_at: AwareDatetime \| None`, `decided_by: UUID \| None` | ? |
| [TeamTask](backend/teams.py#L118) (AssignTask) | `id: UUID`, `description: TaskDescription`, `slot: TimeSlot \| None`, `proposals: list[TeamProposal]`, `deadline_requests: list[TeamDeadlineRequest]`, `work_status: WorkStatus`, `cancelled_at: AwareDatetime \| None`, `cancelled_by: UUID \| None`, `checklist: list[ChecklistItem]`, `schedule_version: int`, `unavailability: Unavailability \| None` | ? |
| [TeamDetail](backend/teams.py#L133) (TeamSummary) | `user_id: UUID`, `invite_code: str \| None`, `members: list[TeamSummary]`, `tasks: list[TeamTask]`, `project_note: str`, `range_reports: list[RangeReport]` | ? |
| [TeamNotification](backend/teams.py#L142) (BaseModel) | `id: UUID`, `team_id: UUID`, `team_name: str`, `task_id: UUID`, `task_title: str`, `source_id: UUID`, `kind: Literal['schedule', 'replacement', 'deadline', 'assignment', 'task_cancelled']`, `status: Literal['pending', 'approved', 'rejected', 'conflict', 'cancelled', 'closed', 'assigned']`, `created_at: AwareDatetime`, `read_at: AwareDatetime \| None` | ? |
| [TeamInbox](backend/teams.py#L155) (BaseModel) | `unread_count: int`, `items: list[TeamNotification]` | ? |
| [RPCData](backend/teams.py#L341) (BaseModel) | ? | ? |

#### team_rescheduling.py

| Class dan basis | Atribut sendiri | Method sendiri |
| --- | --- | --- |
| [ReportInput](backend/team_rescheduling.py#L12) (BaseModel) | `task_id: UUID \| None`, `starts_at: AwareDatetime \| None`, `ends_at: AwareDatetime \| None` | `validate_mode` |
| [SaveReport](backend/team_rescheduling.py#L29) (ReportInput) | `request_id: UUID`, `review: Annotated[str, StringConstraints(pattern='^[a-f0-9]{32}$')]`, `note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]` | ? |
| [ReplacementWindow](backend/team_rescheduling.py#L35) (TimeSlot) | `summarize: bool` | `validate_bounds` |
| [Unavailability](backend/team_rescheduling.py#L46) (BaseModel) | `report_id: UUID`, `starts_at: AwareDatetime \| None`, `ends_at: AwareDatetime \| None`, `note: str \| None` | ? |
| [PendingImpact](backend/team_rescheduling.py#L53) (BaseModel) | `task_id: UUID`, `proposal_id: UUID` | ? |
| [RangeReport](backend/team_rescheduling.py#L58) (Unavailability) | `reporter_id: UUID`, `pending_impacts: list[PendingImpact]` | ? |
| [Candidate](backend/team_rescheduling.py#L63) (TimeSlot) | `slack_minutes: int` | ? |
| [IndividualCandidate](backend/team_rescheduling.py#L67) (Candidate) | `joint_compatible: bool` | ? |
| [VerifiedAlternate](backend/team_rescheduling.py#L71) (BaseModel) | `member_id: UUID`, `slot: Candidate` | ? |
| [Alternative](backend/team_rescheduling.py#L76) (VerifiedAlternate) | `active_tasks: int`, `active_minutes: int` | ? |
| [ReplacementFacts](backend/team_rescheduling.py#L81) (BaseModel) | `task_id: UUID`, `version: int`, `candidates: list[Candidate]`, `individual_candidates: list[IndividualCandidate]`, `recommended: Candidate \| None`, `unplaced_reason: Literal['competes_for_slot', 'no_available_slot'] \| None`, `search_limited: bool`, `checked_window: TimeSlot \| None`, `longest_minutes: int` | ? |
| [VerifiedReplacement](backend/team_rescheduling.py#L93) (ReplacementFacts) | `alternatives: list[VerifiedAlternate]` | ? |
| [ReplacementOptions](backend/team_rescheduling.py#L97) (ReplacementFacts) | `alternatives: list[Alternative]` | ? |
| [SummaryFocus](backend/team_rescheduling.py#L101) (BaseModel) | `focus: int` | ? |
| [ReplacementPlan](backend/team_rescheduling.py#L106) (BaseModel) | `window: TimeSlot`, `options: list[ReplacementOptions]`, `search_limited: bool`, `summary_available: bool`, `summary: str \| None`, `ai_unavailable: bool` | ? |
 


## 7. Database Design

Sumber utama adalah 21 migrasi berurut di [supabase/migrations](supabase/migrations). Skema berikut merupakan hasil pembacaan DDL kumulatif Git. Skema Supabase produksi, versi PostgreSQL produksi, riwayat migrasi remote dan setting Auth aktual belum diverifikasi.

Notasi: `?` nullable, kolom lain NOT NULL; PK = primary key, UQ = unique, FK = foreign key. FK yang ditandai cascade meneruskan penghapusan ke child; FK aktor keputusan/pembatalan memakai SET NULL. Timestamp SQL memakai `timestamptz`. UUID PK tunggal memakai `gen_random_uuid()` jika ditandai generated. `auth.users` disediakan Supabase dan hanya kolom referensinya yang dipetakan di sini.

| Tabel | Kolom dan tipe | Key, constraint, dan cardinality | Migration sumber |
| --- | --- | --- | --- |
| profiles | id uuid default auth.uid(); display_name text | PK/FK id → auth.users.id cascade; akun 1 → profil 0..1. Nama 1–100 dan nonblank. | [initial](supabase/migrations/20261209074242_initial_personal.sql) |
| personal_tasks | id uuid generated; owner_id uuid default auth.uid(); title text; duration_minutes integer; due_at timestamptz?; priority task_priority default medium; created_at timestamptz default now(); session_count integer default 1; completed boolean default false | PK id, FK owner → profiles cascade. Profil 1 → tugas 0..N. Judul 1–200 dan nonblank, durasi dan target sesi positif, due finite bila ada. | [initial](supabase/migrations/20261209074242_initial_personal.sql), [sessions](supabase/migrations/20261209100000_personal_task_sessions.sql), [completion](supabase/migrations/20261212100000_personal_future_slots_and_completion.sql) |
| calendar_slots | id uuid generated; owner_id uuid default auth.uid(); kind calendar_slot_kind default fixed_agenda; title text; starts_at dan ends_at timestamptz; personal_task_id uuid?; team_task_id uuid? | PK id, FK owner → profiles cascade, FK task → masing-masing tabel task cascade. Personal task 1 → slot 0..N. Team task 1 → slot 0..1 karena UQ team_task_id. Kind harus sesuai FK task. Judul 1–200/nonblank, waktu finite dan terurut. GiST exclusion owner + overlap range setengah terbuka. | [calendar](supabase/migrations/20261209090000_create_calendar_slots.sql), [personal link](supabase/migrations/20261209110000_save_personal_task_schedule.sql), [team link](supabase/migrations/20261210140000_team_approval.sql) |
| teams | id uuid generated; name text; invite_code text generated; project_note text default string kosong | PK id; UQ invite_code; nama trim 1–100 dan note ≤4000. | [approval](supabase/migrations/20261210140000_team_approval.sql), [work progress](supabase/migrations/20261210150000_team_work_progress.sql) |
| team_members | team_id uuid; user_id uuid; role text | PK (team_id,user_id); FK ke teams/profiles cascade. Relasi N:M profil–tim. Role leader/member, UQ parsial team_id untuk leader. | [approval](supabase/migrations/20261210140000_team_approval.sql) |
| team_tasks | id uuid generated; team_id dan assignee_id uuid; title text; duration_minutes integer?; due_at timestamptz; priority task_priority; work_status text default not_started; schedule_version bigint default 0; description text default string kosong; has_progress_history boolean default false; cancelled_at timestamptz?; cancelled_by uuid? | PK id; FK (team_id,assignee_id) → team_members cascade; cancelled_by → profiles SET NULL. Membership 1 → tugas 0..N. Judul trim 1–200, durasi >0 jika ada, due finite, description ≤2000. Work status not_started/in_progress/done. | [approval](supabase/migrations/20261210140000_team_approval.sql), [progress](supabase/migrations/20261210150000_team_work_progress.sql), [unavailability](supabase/migrations/20261211100000_team_unavailability.sql), [manage](supabase/migrations/20261211120000_manage_team_tasks.sql), [deadline-only](supabase/migrations/20261211130000_team_deadline_only_tasks.sql), [cancel](supabase/migrations/20261211140000_cancel_team_tasks.sql) |
| team_schedule_proposals | id uuid generated; task_id dan proposer_id uuid; old_starts_at dan old_ends_at timestamptz?; starts_at dan ends_at timestamptz; status text default pending; created_at timestamptz default now(); decided_at timestamptz?; decided_by uuid?; old_schedule_version bigint? | PK id; task → team_tasks, proposer → profiles cascade; decider → profiles SET NULL. Task 1 → proposal 0..N, UQ parsial task untuk pending. Waktu finite dan terurut. Status pending/approved/rejected/conflict/cancelled. | [approval](supabase/migrations/20261210140000_team_approval.sql), [version](supabase/migrations/20261211100000_team_unavailability.sql), [cancel](supabase/migrations/20261211140000_cancel_team_tasks.sql) |
| team_task_checklist | id uuid generated; task_id uuid; title text; completed boolean default false; created_at timestamptz default now() | PK id; FK task → team_tasks cascade, task 1 → item 0..N, judul trim 1–200. | [work progress](supabase/migrations/20261210150000_team_work_progress.sql) |
| team_unavailability | id uuid; team_id dan reporter_id uuid; starts_at dan ends_at timestamptz?; note text; created_at timestamptz default now() | PK id; FK (team_id,reporter_id) → team_members cascade. UQ (team_id,reporter_id,starts_at,ends_at) dengan semantik NULL PostgreSQL. Kedua waktu kosong untuk laporan per task, atau keduanya finite dan terurut untuk range. Note ≤300. | [unavailability](supabase/migrations/20261211100000_team_unavailability.sql) |
| team_unavailability_tasks | report_id dan task_id uuid; schedule_version bigint; resolved_at timestamptz? | PK (task_id,schedule_version); FK report → team_unavailability, task → team_tasks, keduanya cascade. Satu versi task punya paling banyak satu impact, report punya 0..N impact. | [unavailability](supabase/migrations/20261211100000_team_unavailability.sql) |
| team_unavailability_proposals | report_id dan proposal_id uuid | PK pasangan; FK report → team_unavailability dan proposal → team_schedule_proposals, keduanya cascade. Asosiasi N:M. | [unavailability](supabase/migrations/20261211100000_team_unavailability.sql) |
| team_task_assignment_receipts | id uuid; team_id uuid; payload_hash bytea? | PK id; FK team → teams cascade. ID berkorespondensi dengan task melalui RPC, tanpa FK ke task. Hash null menandai penghapusan. | [manage tasks](supabase/migrations/20261211120000_manage_team_tasks.sql), [assign final](supabase/migrations/20261214100000_allow_team_leader_self_assignment.sql) |
| team_deadline_requests | id uuid generated; task_id dan requester_id uuid; old_due_at dan proposed_due_at timestamptz; reason text; status text default pending; closed_reason text?; created_at timestamptz default now(); decided_at timestamptz?; decided_by uuid? | PK id; FK task/requester cascade; decider SET NULL. Task 1 → request 0..N; UQ parsial untuk pending. Usulan > deadline awal dan finite; alasan 1–300/nonblank. Status pending/approved/rejected/closed. closed_reason hanya untuk closed, task_inactive/deadline_changed. decided_at null iff pending. | [deadline requests](supabase/migrations/20261211150000_team_deadline_extensions.sql) |
| team_notifications | id uuid generated; team_id, recipient_id, task_id, source_id uuid; kind dan status text; created_at timestamptz default clock_timestamp(); read_at timestamptz? | PK id; FK (team_id,recipient_id) → team_members dan task → team_tasks cascade. UQ (recipient_id,kind,source_id,status). Jenis schedule/replacement/deadline/assignment/task_cancelled. Status pending/approved/rejected/conflict/cancelled/closed/assigned. Inbox mengurutkan unread terlebih dahulu dan mengambil hingga 50 item; unread_count menghitung semua unread penerima. | [inbox](supabase/migrations/20261212110000_team_approval_notifications.sql), [responsibility](supabase/migrations/20261213100000_team_responsibility_notifications.sql) |
| team_submission_receipts | actor_id dan request_id uuid; fingerprint bytea; source_id uuid? | PK (actor_id,request_id); FK actor → profiles cascade. source_id tanpa FK karena dapat merujuk beberapa jenis submission. | [submit_once](supabase/migrations/20261212110000_team_approval_notifications.sql) |
Enum SQL `task_priority = low, medium, high`; `calendar_slot_kind = fixed_agenda, personal_task, team_task`. Role dan status Tim memakai text dengan CHECK. PostgreSQL composite type `rangkai_team_joint_task` memuat `id uuid`, `schedule_version bigint`, `priority task_priority`, `due_at timestamptz`, `duration_minutes integer`, `old_start timestamptz`, `available tstzmultirange`; digunakan oleh alokasi bersama. [enum prioritas](supabase/migrations/20261209074242_initial_personal.sql), [enum kalender awal](supabase/migrations/20261209090000_create_calendar_slots.sql), [jenis Personal](supabase/migrations/20261209110000_save_personal_task_schedule.sql), [jenis Tim](supabase/migrations/20261210140000_team_approval.sql), [composite](supabase/migrations/20261211160000_team_joint_allocation.sql).

### RLS, transaksi dan trigger

- **Personal.** RLS aktif pada profiles, personal_tasks dan calendar_slots. Policy own menggunakan `auth.uid()`. Profil select/insert/update dibatasi identitas. Tugas select/insert/update/delete dibatasi owner, dan grant update biasa tersisa untuk `completed` setelah pencabutan kolom edit. Slot dapat dibaca oleh pemilik untuk semua jenis, dengan mutasi langsung hanya fixed_agenda. [initial](supabase/migrations/20261209074242_initial_personal.sql), [calendar](supabase/migrations/20261209090000_create_calendar_slots.sql), [grants edit](supabase/migrations/20261213110000_edit_personal_task_and_read_team_inbox.sql), [fixed agenda mutation](supabase/migrations/20261213120000_manage_fixed_agenda.sql).
- **Sesi Personal.** `save_personal_task_schedule`, `change_personal_task_session` dan `rangkai_personal_edit_task` memakai lock tugas agar validasi dan mutasi berseri. `validate_personal_task_sessions` memeriksa timezone, durasi, deadline dan hari. `protect_scheduled_personal_task` menjaga kolom tugas terjadwal, sedangkan `check_personal_slot_start` menolak insert/move slot Personal yang kedaluwarsa atau tugas selesai. [protect](supabase/migrations/20261209110000_save_personal_task_schedule.sql), [session transactions](supabase/migrations/20261210130000_manage_personal_task_sessions.sql), [completion trigger](supabase/migrations/20261212100000_personal_future_slots_and_completion.sql), [edit transaction](supabase/migrations/20261213110000_edit_personal_task_and_read_team_inbox.sql).
- **Tim.** RLS aktif dan grant tabel langsung ditarik untuk role browser. RPC yang diberi execute untuk authenticated memakai pemeriksaan `rangkai_team_role` atau scope `auth.uid()` pada jalur terkait. RPC bisnis `SECURITY DEFINER` memakai search path kosong dan referensi objek terkwalifikasi. Lock baris dan unique index mengatur proposal pending, versi slot, request dan retry. [ACL team awal](supabase/migrations/20261210140000_team_approval.sql), [ketersediaan](supabase/migrations/20261211100000_team_unavailability.sql), [deadline/detail final](supabase/migrations/20261211150000_team_deadline_extensions.sql), [receipt](supabase/migrations/20261212110000_team_approval_notifications.sql).
- **Trigger Tim.** `rangkai_team_record_work_status` dan `rangkai_team_record_checklist` mencatat histori progres. `rangkai_team_close_inactive_deadlines` menutup deadline request yang tak aktif. `rangkai_team_notify_decision` dan `rangkai_team_notify_responsibility` memberi event inbox dari perubahan proposal, request atau penugasan/pembatalan. [progres](supabase/migrations/20261211120000_manage_team_tasks.sql), [deadline](supabase/migrations/20261211150000_team_deadline_extensions.sql), [trigger inbox awal](supabase/migrations/20261212110000_team_approval_notifications.sql), [trigger inbox final](supabase/migrations/20261213100000_team_responsibility_notifications.sql).


## 8. System Architecture

1. **Browser.** React SPA dengan navigasi hash mengelola view, form, draf, preferensi, sesi dan interaksi kalender. HTTPS ke Supabase Auth melalui SDK. Request JSON ke API memakai relative path dan bearer. [main.tsx](frontend/src/main.tsx), [PersonalWorkspace](frontend/src/PersonalWorkspace.tsx), [supabase.ts](frontend/src/supabase.ts), [teamRequest](frontend/src/teamRequest.ts).
2. **Backend FastAPI.** Handler memvalidasi dan menormalkan input, mengoordinasikan query, planner, provider, dan format respons. HTTPX mengakses REST/RPC Supabase, lewat bearer pengguna dan publishable key. Python mengelola error transport/decoding sebelum respons mencapai browser. [main.py](backend/main.py), [teams.py](backend/teams.py), [upstream.py](backend/upstream.py).
3. **Data/Auth.** Supabase Auth mengelola kredensial dan token. PostgREST mengeksekusi operasi tabel atau RPC dalam PostgreSQL. Database menyimpan state komit dan memeriksa kepemilikan, membership, serialisasi perubahan, integritas dan overlap. [initial](supabase/migrations/20261209074242_initial_personal.sql), [calendar](supabase/migrations/20261209090000_create_calendar_slots.sql), [team approval](supabase/migrations/20261210140000_team_approval.sql).
4. **AI.** Backend memanggil Groq atau Gemini melalui HTTPS untuk intent terstruktur. Ringkasan Tim memakai Groq bila diminta dan tersedia, dengan fakta opsi dari SQL. Provider tidak memiliki jalur commit jadwal. [personal_intent/request_intent](backend/assistant.py#L481), [summarize_replacements](backend/team_rescheduling.py#L140).
5. **Scheduling.** Pencarian Personal memakai `find_sessions` dan perencanaan harian `plan_day` di Python. Alokasi pengganti Tim memakai range/multirange dan pencarian terbatasi dalam PostgreSQL. Keduanya memisahkan kalkulasi kandidat dari validasi komit. [scheduling.py](backend/scheduling.py), [daily_plan.py](backend/daily_plan.py), [joint allocation](supabase/migrations/20261211160000_team_joint_allocation.sql).


## 9. Deployment Architecture

| Node | Runtime dan koneksi dari repository | Verifikasi |
| --- | --- | --- |
| Browser pengguna | Asset statis hasil TypeScript/Vite build. HTTPS ke frontend, Supabase Auth dan API lewat rewrite. | Build command di [package.json](frontend/package.json). |
| Vercel web | `frontend/vercel.json` meneruskan `/api/:path*` ke origin API Vercel berbeda. | Konfigurasi di [vercel.json](frontend/vercel.json). Project settings dan deployment yang menerima commit ini belum diverifikasi. |
| Origin API | Target rewrite berupa host Vercel. Aplikasi ASGI dari `backend/main.py`. Lokal README menjalankan Uvicorn dan mensyaratkan Python 3.11+. | Runtime/region/build config origin produksi belum terverifikasi. [main.py](backend/main.py), [README](README.md). |
| Supabase | Endpoint Auth dan Data API melalui HTTPS, PostgreSQL di belakang layanan. Konfigurasi contoh menyebut URL/publishable key dari proyek yang sama pada web dan backend. | Project runtime, migrasi dan kebijakan Auth produksi belum diverifikasi. [supabase/config.jsonc](supabase/config.jsonc), [README](README.md). |
| Provider AI | Groq default untuk Personal dan ringkasan Tim. Gemini opsi parsing Personal. Konfigurasi model/provider dan credential berada pada proses backend. | Provider/model yang aktif di produksi belum diverifikasi. [assistant.py](backend/assistant.py), [README](README.md). |
| Dev workstation | Frontend Vite di loopback port 5173 meneruskan `/api` dan `/health` ke backend Uvicorn loopback port 8000. | Proxy `/health` tercatat pada Vite, rewrite produksi hanya menyebut `/api`. [vite.config.ts](frontend/vite.config.ts), [vercel.json](frontend/vercel.json), [README](README.md). |


## 10. Recommended UML Coverage

Rekomendasi **14 diagram**. Gunakan katalog §4 sebagai spesifikasi swimlane dan §5 untuk pesan HTTP. Pertahankan nama class dan tabel dari §6–7 untuk traceability.

| Jenis | Jumlah | Cakupan |
| --- | ---: | --- |
| Use Case | 1 | Boundary Rangkai, pengunjung, pengguna bersesi, anggota/assignee dan ketua. Kelompokkan Personal/Tim, dengan Auth/AI provider sebagai aktor pendukung bila interaksi eksternal perlu terlihat. |
| Activity | 4 | (1) Tugas Personal, simpan sesi dan reschedule W2/W5; (2) siklus draf/plan Asisten W4; (3) siklus proposal sesi, termasuk laporan absen dan opsi W9/W10; (4) permintaan deadline-only W11. |
| Sequence | 4 | (1) Login → sesi → penyiapan profil W1; (2) simpan sesi Personal dengan race/overlap W2; (3) assign idempoten beserta inbox W7/W12; (4) putuskan proposal dan commit slot/notification atomik W9/W12. |
| Class | 2 | (1) Skema API Personal, kalender, draft dan planner; (2) skema Tim, proposal, deadline, checklist, inbox dan replacement. Tampilkan fungsi modul sebagai tanggung jawab modul, bukan class rekaan. |
| ERD | 1 | 15 tabel aplikasi dan auth.users sebagai entitas eksternal. Tampilkan FK komposit, asosiasi per versi, partial unique dan referensi event tanpa FK sebagai catatan. |
| System Architecture | 1 | Browser, FastAPI, Auth/Data API, PostgreSQL, AI provider dan dua lokasi logika scheduling. Fokus pada tanggung jawab, protokol, baca dan komit. |
| Deployment | 1 | Browser, Vercel web dan origin API, Supabase dan provider AI. Tandai detail produksi yang belum diverifikasi. |

Agenda, progres dan dashboard tercakup dalam use case, class dan ERD. Sequence dipilih untuk memperlihatkan batas layanan, otorisasi atau transaksi; activity dipilih untuk percabangan bisnis.
