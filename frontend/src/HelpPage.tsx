import { useEffect } from 'react'
import type { ReactNode } from 'react'

const topics = [
  { id: 'mulai', title: 'Mulai pakai Rangkai' },
  { id: 'personal', title: 'Tugas Personal dan Kalender' },
  { id: 'asisten', title: 'Susun rencana dengan Asisten AI' },
  { id: 'tim', title: 'Kerja dalam Tim' },
  { id: 'akun', title: 'Pengaturan akun' },
  { id: 'kendala', title: 'Kalau ada kendala' },
] as const

const linkClass = 'rounded-sm font-semibold text-indigo-800 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-indigo-600'
const headingClass = 'scroll-mt-5 rounded-sm text-xl font-bold tracking-tight text-slate-950 focus:outline-2 focus:outline-offset-4 focus:outline-indigo-600'

function HelpSection({ id, children }: { id: typeof topics[number]['id']; children: ReactNode }) {
  return (
    <section aria-labelledby={`bantuan-${id}`} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
      <h2 id={`bantuan-${id}`} tabIndex={-1} className={headingClass}>{topics.find(topic => topic.id === id)?.title}</h2>
      {children}
    </section>
  )
}

function Guide({ title, when, steps, result }: { title: string; when: string; steps: ReactNode[]; result: ReactNode }) {
  return (
    <div className="space-y-2 border-t border-slate-200 pt-4">
      <h3 className="text-base font-semibold text-slate-950">{title}</h3>
      <p>{when}</p>
      <ol className="list-decimal space-y-1.5 pl-5 marker:font-semibold">
        {steps.map((step, index) => <li key={index} className="pl-1">{step}</li>)}
      </ol>
      <p><strong className="text-slate-950">Hasil.</strong> {result}</p>
    </div>
  )
}

function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
      <summary className="cursor-pointer rounded-sm font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-indigo-600">{title}</summary>
      <p className="mt-2">{children}</p>
    </details>
  )
}

function focusTopic(id: string) {
  const heading = document.getElementById(`bantuan-${id}`)
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView({ block: 'start' })
}

export default function HelpPage({ topic }: { topic: string | null }) {
  useEffect(() => {
    if (topic) focusTopic(topic)
  }, [topic])

  return (
    <div className="max-w-5xl space-y-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Bantuan Rangkai</h1>
        <p className="max-w-prose text-sm leading-relaxed text-slate-700 sm:text-base">Mulai mengatur tugas dan jadwal, atau pilih topik untuk menemukan langkah berikutnya.</p>
      </header>

      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="Topik bantuan" className="rounded-xl border border-slate-200 bg-white p-4 xl:sticky xl:top-5">
          <p className="mb-2 text-sm font-semibold text-slate-950">Topik bantuan</p>
          <ul className="grid gap-x-4 gap-y-2 text-sm min-[360px]:grid-cols-2 xl:grid-cols-1">
            {topics.map(({ id, title }) => (
              <li key={id}>
                <a href={`#bantuan?topik=${id}`} aria-current={topic === id ? 'location' : undefined} className={linkClass} onClick={() => {
                  if (topic === id) focusTopic(id)
                }}>{title}</a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-4 text-sm leading-relaxed text-slate-700 sm:text-base">
          <HelpSection id="mulai">
            <p>Pakai <strong>Personal</strong> untuk pekerjaan sendiri, seperti belajar ujian. Pakai <strong>Tim</strong> untuk membagi pekerjaan dan menyepakati jadwal bersama, seperti latihan presentasi kelompok.</p>
            <Guide title="Gabung ke Tim dengan kode" when="Pakai cara ini jika kelompokmu sudah punya Tim." steps={[
              <>Buka <a className={linkClass} href="#tim">Tim</a>. Pilih <strong>Gabung tim</strong> di halaman awal. Jika sudah punya tim, buka <strong>Kelola tim</strong>, lalu pilih <strong>Gabung tim</strong>.</>,
              <>Masukkan <strong>Kode tim</strong> dari Ketua, lalu pilih <strong>Gabung tim</strong>.</>,
            ]} result="Ruang kerja Tim terbuka dan kamu bisa melihat tugas kelompok." />
            <p>Untuk mulai sendiri, langsung <a className={linkClass} href="#tugas-personal?baru=1">buat tugas Personal</a>.</p>
          </HelpSection>

          <HelpSection id="personal">
            <Guide title="Catat atau koreksi tugas Personal" when="Gunakan ini saat mencatat tugas baru atau mengubah tugas yang belum memiliki sesi tersimpan." steps={[
              <>Buka <a className={linkClass} href="#tugas-personal">Tugas Personal</a>, lalu pilih <strong>Tambah tugas</strong>.</>,
              <>Isi judul, durasi, prioritas, dan deadline jika ada. Pilih <strong>Beberapa hari</strong> jika ingin mengerjakan tugas dalam beberapa sesi pada hari berbeda. Pilih <strong>Simpan tugas</strong>.</>,
              <>Untuk mengoreksi tugas tanpa sesi tersimpan, pilih <strong>Edit tugas</strong>, lalu <strong>Simpan perubahan</strong>.</>,
            ]} result="Tugas tercatat di daftar. Kamu bisa mengatur sesi setelahnya." />
            <Guide title="Cari waktu untuk mengerjakan tugas" when="Pakai cara ini untuk tugas aktif yang masih punya sesi belum terjadwal dan deadline yang masih memungkinkan." steps={[
              <>Di tugas, pilih <strong>Cari waktu</strong>. Jika sebagian sesi sudah tersimpan, angka pada tombol menunjukkan sesi yang masih perlu dicari.</>,
              <>Isi tanggal dan jam pencarian, lalu pilih <strong>Cari slot</strong>.</>,
              <>Periksa tanggal dan jam usulan. Jika semua sesi yang dicari ditemukan, pilih <strong>Simpan ke Kalender</strong>.</>,
            ]} result={<>Setelah penyimpanan berhasil, pilih <strong>Lihat di Kalender</strong> untuk membuka pekan sesi tersebut.</>} />
            <Guide title="Pahami entri di Kalender" when="Gunakan label entri untuk melihat mana yang mengisi jam dan mana yang menandai batas akhir." steps={[
              <>Untuk jadwal yang jamnya sudah ditentukan, buka <a className={linkClass} href="#kalender">Kalender</a>, pilih <strong>Tambah agenda</strong>, masukkan judul serta waktu mulai dan selesai, lalu pilih <strong>Simpan agenda</strong>.</>,
              <>Baca jenisnya di kartu. <strong>Agenda tetap</strong> adalah jadwal seperti kuliah 09:00–11:00. <strong>Sesi tugas Personal</strong> muncul setelah sesi tugasmu disimpan. <strong>Sesi Tim</strong> muncul untuk penanggung jawab setelah Ketua menyetujui sesi.</>,
              <>Di <strong>Tim</strong>, buka tab <strong>Jadwal</strong> untuk membedakan <strong>Deadline</strong> dan <strong>Sesi disetujui</strong>.</>,
            ]} result="Kuliah 09:00–11:00 mengisi waktu saat mencari slot. Deadline 17:00 menunjukkan batas akhir tugas dan jam itu tetap tersedia jika tidak ada sesi atau agenda lain yang mengisinya." />
            <Guide title="Koreksi agenda tetap" when="Ubah Agenda tetap jika jam yang sudah pasti bergeser. Untuk pekerjaan yang masih perlu dicari jamnya, catat sebagai Tugas Personal." steps={[
              <>Di header <strong>Kalender Personal</strong>, pilih <strong>Kelola agenda</strong> untuk membuka daftar agenda tetap pada pekan yang ditampilkan.</>,
              <>Pada agenda yang ingin dikoreksi, pilih <strong>Edit agenda</strong>, ubah judul atau jam, lalu pilih <strong>Simpan agenda</strong>.</>,
              <>Jika agenda batal, pilih <strong>Hapus agenda</strong>. Periksa judul dan jamnya, lalu konfirmasi dengan <strong>Hapus agenda</strong> atau pilih <strong>Batal</strong>.</>,
            ]} result="Jika jam baru bentrok, agenda tetap berlaku di jam lama. Setelah penghapusan berhasil, jam itu tersedia lagi untuk dicari." />
          </HelpSection>

          <HelpSection id="asisten">
            <Guide title="Periksa draf sebelum menyusun rencana" when="Pakai Asisten saat ingin menyusun beberapa kegiatan dari satu pesan." steps={[
              <>Buka <a className={linkClass} href="#asisten">Asisten AI</a>, tulis kebutuhanmu, lalu pilih <strong>Kirim</strong>. Contoh <q>Besok aku senggang jam 2 siang sampai 9 malam. Bantu atur revisi slide 1 jam prioritas tinggi dan belanja 30 menit.</q></>,
              <>Di <strong>Draf rencana</strong>, periksa tanggal dan jam senggang serta nama, durasi, dan prioritas tiap kegiatan. Isi bagian yang kosong atau koreksi hasilnya. Jika chat gagal, pilih <strong>Coba lagi</strong> atau <strong>Lanjutkan lewat formulir</strong> untuk mengisi draf.</>,
              <>Pilih <strong>Susun rencana</strong>. Jika perlu memperbaiki draf, pilih <strong>Ubah rencana</strong>.</>,
            ]} result="Asisten menampilkan sesi yang muat dan alasan jika ada kegiatan yang belum muat. Rencana masih berupa usulan sampai kamu menyimpan slot." />
            <Guide title="Simpan slot usulan AI" when="Gunakan jalur ini saat hasil Asisten menampilkan slot yang ingin kamu simpan." steps={[
              <>Untuk tugas tersimpan dengan aksi <strong>Simpan ke Kalender</strong>, pilih aksi itu dan periksa jadwalnya. Jika muncul <strong>Cari waktu di Tugas Personal</strong>, lanjutkan penjadwalan dari tugas tersebut.</>,
              <>Untuk kegiatan baru, pilih <strong>Buat tugas</strong>. Periksa judul, durasi, dan prioritas yang dibawa ke form, lalu pilih <strong>Simpan tugas</strong>.</>,
              <>Periksa tanggal dan jam, lalu pilih <strong>Konfirmasi simpan</strong>. Setelah membuat tugas baru, kamu juga bisa memilih <strong>Batal konfirmasi</strong> agar tugas tetap tercatat sebagai <strong>Belum terjadwal</strong>.</>,
            ]} result={<>Kalender berubah setelah konfirmasi berhasil. Jika slot sudah bentrok atau tidak bisa dipakai lagi, tugasmu tetap tercatat. Pilih <strong>Cari waktu</strong> dari tugas untuk mendapatkan slot lain.</>} />
          </HelpSection>

          <HelpSection id="tim">
            <p>Tugas seperti <em>siapkan laporan</em> cukup punya deadline. Untuk kegiatan seperti <em>latihan presentasi</em> yang perlu jam bersama, Ketua mengaktifkan <strong>Jadwalkan sesi Tim</strong> saat menugaskan.</p>
            <Guide title="Ketua · Tugaskan pekerjaan" when="Buka Tim yang sudah punya anggota untuk membagikan pekerjaan." steps={[
              <>Di <a className={linkClass} href="#tim">Tim</a>, buka tab <strong>Tugas</strong>, lalu <strong>Tugaskan pekerjaan</strong>.</>,
              <>Isi judul, penanggung jawab, deadline, dan prioritas. Jika perlu sesi di Kalender, aktifkan <strong>Jadwalkan sesi Tim</strong> dan isi <strong>Durasi sesi</strong>.</>,
              <>Pilih <strong>Tugaskan</strong>. Saat muncul <strong>Tugas dibuat</strong>, gunakan <strong>Lihat tugas</strong> untuk membuka tugasnya.</>,
            ]} result="Tugas muncul di daftar. Tugas yang cukup punya deadline bisa langsung dikerjakan tanpa pengajuan jadwal." />
            <Guide title="Anggota · Ajukan jadwal sesi" when="Pakai ini jika kamu penanggung jawab tugas bersesi yang masih aktif dan belum ada usulan yang menunggu." steps={[
              <>Buka tugas dan pilih <strong>Ajukan jadwal</strong>. Jika usulan terakhir ditolak atau bentrok dan aksi <strong>Ajukan ulang</strong> tersedia, pilih aksi itu.</>,
              <>Isi waktu pada <strong>Mulai usulan</strong> dan pilih <strong>Kirim usulan</strong>.</>,
            ]} result={<>Jam yang diajukan berstatus <strong>Menunggu persetujuan</strong>. Sesi masuk Kalender setelah disetujui.</>} />
            <Guide title="Ketua · Tinjau usulan jadwal" when="Pakai ini saat ada usulan awal atau pengganti yang menunggu keputusan." steps={[
              <>Di <strong>Ringkasan</strong>, cari usulan pada <strong>Menunggu persetujuan</strong>, lalu pilih <strong>Tinjau</strong>. Dari kartu tugas, gunakan <strong>Tinjau usulan</strong>.</>,
              <>Periksa jam yang diajukan dan jadwal saat ini jika ada, lalu pilih <strong>Setujui</strong> atau <strong>Tolak</strong>.</>,
            ]} result="Persetujuan mengecek kembali ketersediaan waktu. Jika berhasil, sesi muncul di Jadwal. Jika bentrok atau ditolak, jam usulan tidak masuk Kalender dan jadwal sebelumnya tetap tercatat jika ada." />
            <Guide title="Anggota · Ganti jadwal saat berhalangan" when="Pakai ini jika kamu penanggung jawab tugas aktif dengan sesi disetujui yang tidak bisa kamu hadiri." steps={[
              <>Buka <strong>Saya berhalangan</strong> pada tugas. Untuk <strong>Sesi tugas ini</strong>, pilih <strong>Pratinjau dampak</strong>. Untuk <strong>Beberapa sesi dalam rentang waktu</strong>, isi rentang dan pilih <strong>Lihat tugas terdampak</strong> untuk melihat sesi disetujui dan usulan menunggu yang terpengaruh.</>,
              <>Periksa dampaknya, tambahkan catatan jika perlu, lalu pilih <strong>Kirim laporan</strong>.</>,
              <>Pilih <strong>Cari waktu pengganti</strong>, isi rentang, lalu pilih <strong>Periksa waktu tersedia</strong>. Pada jam yang cocok, pilih <strong>Usulkan slot ini</strong>. Untuk laporan beberapa sesi, gunakan <strong>Lihat rencana bersama</strong> jika tersedia.</>,
            ]} result={<>Jadwal lama tetap tercatat selama pengganti menunggu atau jika usulannya bentrok. Saat bentrok, buka lagi <strong>Cari waktu pengganti</strong> untuk memilih slot lain. Jadwal berpindah setelah pengganti berhasil disetujui.</>} />
            <Guide title="Buka tugas dari notifikasi" when="Gunakan lonceng untuk menindaklanjuti pemberitahuan Tim." steps={[
              <>Buka lonceng <strong>Notifikasi</strong> di header, lalu pilih <strong>Buka tugas</strong> pada pemberitahuan yang ingin ditinjau.</>,
              <>Jika ada notifikasi belum dibaca, pilih <strong>Tandai semua dibaca</strong> untuk menandai semua notifikasi akunmu sekaligus.</>,
            ]} result="Indikator belum dibaca diperbarui. Pemberitahuan tetap bisa dibuka dan tautannya mengikuti akses ke tugas." />
          </HelpSection>

          <HelpSection id="akun">
            <Guide title="Ubah profil, keamanan, dan preferensi" when="Buka Pengaturan untuk memperbarui akun atau tampilan Rangkai." steps={[
              <>Di <a className={linkClass} href="#pengaturan">Pengaturan</a>, ubah <strong>Nama tampilan</strong> pada <strong>Profil</strong> dan pilih <strong>Simpan profil</strong>. Email tampil sebagai baca-saja.</>,
              <>Untuk akun dengan kata sandi, buka <strong>Keamanan akun</strong>, lalu <strong>Ubah kata sandi</strong>. Isi kata sandi saat ini, kata sandi baru, dan konfirmasinya. Pilih <strong>Simpan kata sandi</strong>.</>,
              <>Di <strong>Zona waktu &amp; tema</strong>, pilih <strong>Zona waktu</strong> dan atur <strong>Tema</strong> ke <strong>Terang</strong>, <strong>Gelap</strong>, atau <strong>Sistem</strong> untuk mengikuti perangkat.</>,
            ]} result="Nama tampilan diperbarui setelah disimpan. Perubahan zona menyesuaikan jam yang ditampilkan tanpa memindahkan jadwal tersimpan. Tema langsung diterapkan." />
          </HelpSection>

          <HelpSection id="kendala">
            <Question title="Kenapa usulan belum muncul di Kalender?">
              Usulan Personal baru masuk Kalender setelah berhasil disimpan. Pilih <strong>Simpan ke Kalender</strong> pada hasil <strong>Cari waktu</strong>, atau <strong>Konfirmasi simpan</strong> pada ringkasan Asisten. Untuk usulan Tim yang <strong>Menunggu persetujuan</strong>, tunggu keputusan Ketua.
            </Question>
            <Question title="Apa yang harus dilakukan saat waktu bentrok atau hanya sebagian sesi ditemukan?">
              Untuk bentrok Personal, pilih <strong>Cari waktu lagi</strong> atau buka <strong>Cari waktu</strong> dari tugas. Jika baru sebagian sesi ditemukan, perluas tanggal atau jam di form dan pilih <strong>Cari slot</strong> lagi. Untuk pengganti Tim yang bentrok, buka <strong>Cari waktu pengganti</strong> dan usulkan slot lain. Jadwal lama tetap berlaku.
            </Question>
            <Question title="Kenapa Edit tugas tidak tampil?">
              Di Personal, <strong>Edit tugas</strong> tersedia selama tugas belum punya sesi tersimpan. Jika sudah punya sesi, pilih <strong>Kelola jadwal</strong> untuk meninjau atau mengubah sesi. Di Tim, <strong>Edit tugas</strong> tersedia untuk Ketua melalui menu <strong>⋯</strong> pada tugas yang belum dibatalkan.
            </Question>
          </HelpSection>
        </div>
      </div>
    </div>
  )
}
