# Notify Worker

Worker ini menerima webhook HTTPS dan mengirim pesan data FCM ke satu perangkat Android. D1 menyimpan ID perangkat, hash kunci perangkat, token FCM dan waktu perubahan. Worker tidak menyimpan isi notifikasi. Tidak ada polling atau antrean pengiriman ulang di Worker.

## Persiapan

Gunakan Node.js 24, akun Cloudflare dan project Firebase `notify-82a89`. Aktifkan Firebase Cloud Messaging API v1. Buat service account khusus dengan izin `cloudmessaging.messages.create` pada project tersebut. Simpan JSON privat di luar repositori. Ganti kunci yang pernah dibagikan dan cabut kunci lama setelah penggantinya aktif.

Jalankan perintah berikut dari direktori utama repositori `notify-worker`.

```sh
node worker.test.mjs
npx wrangler@4 login
npx wrangler@4 d1 create notify-push
```

Salin UUID D1 dari hasil perintah terakhir ke `database_id` di `wrangler.toml`. Pertahankan binding `DB`. Jika nama Worker sudah dipakai oleh aplikasi lain, ubah `name` sebelum deploy.

```sh
npx wrangler@4 d1 execute notify-push --remote --file schema.sql
npx wrangler@4 deploy
npx wrangler@4 secret put FIREBASE_SERVICE_ACCOUNT < /lokasi/privat/service-account-baru.json
npx wrangler@4 secret put REGISTER_TOKEN
npx wrangler@4 secret put WEBHOOK_TOKEN
```

Buat dua token acak **berbeda** dengan pengelola kata sandi atau jalankan `openssl rand -hex 32` dua kali. Gunakan satu untuk setiap prompt. Simpan keduanya secara privat. Jangan masukkan token atau kunci privat ke `wrangler.toml`, Git, APK, log, atau URL.

- `REGISTER_TOKEN` dipakai pemilik perangkat saat mendaftar. Ganti token setelah pendaftaran jika diperlukan. Aplikasi menggunakan kunci perangkat tersendiri untuk pembaruan token dan pemutusan.
- `WEBHOOK_TOKEN` dipakai server pengirim. Token ini berlaku untuk semua ID yang diketahui di Worker tersebut. Gunakan satu Worker untuk satu kelompok tepercaya.
- `FIREBASE_SERVICE_ACCOUNT` hanya untuk Cloudflare. File ini berbeda dari konfigurasi Android `google-services.json`.

## Hubungkan Android

1. Instal [Notify](https://github.com/zlyvo/notify) 1.1.0 di perangkat dengan Google Play services dan izinkan notifikasi.
2. Buka **Settings → Firebase Cloud Messaging**. Isi URL HTTPS dari hasil deploy, misalnya `https://notify-push.example.workers.dev`, tanpa path. Masukkan `REGISTER_TOKEN`, lalu pilih **Register device**.
3. Salin URL webhook yang muncul di Home. Untuk menguji FCM, biarkan server lokal dan polling mati.
4. Pada server pengirim, isi variabel lingkungan `NOTIFY_URL` dengan URL yang disalin dan `WEBHOOK_TOKEN` dengan token pengirim. Jalankan perintah berikut.

```sh
curl -i "$NOTIFY_URL" \
  -H "Authorization: Bearer $WEBHOOK_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Pembayaran","message":"Pesanan #123 lunas","order":{"id":123}}'
```

HTTP 202 berarti FCM menerima permintaan. Periksa notifikasi di HP dan tab **History** untuk memastikan pesan sampai. Pengiriman dapat tertunda oleh Android, jaringan, atau penghentian paksa aplikasi. Pesan prioritas tinggi ditujukan untuk notifikasi yang terlihat pengguna. Batas data Worker adalah 4.000 byte setelah pengemasan JSON, termasuk metadata.

## API

| Metode dan path | Otorisasi Bearer | Fungsi |
| --- | --- | --- |
| POST /api/register | REGISTER_TOKEN | Mendaftarkan ID, kunci perangkat dan token FCM |
| PUT /api/device/{id} | Kunci perangkat | Memperbarui token FCM saat berubah |
| DELETE /api/device/{id} | Kunci perangkat | Menghapus perangkat dari D1 |
| POST /api/webhook/{id} | WEBHOOK_TOKEN | Mengirim objek JSON melalui FCM |

Jika HTTP 401 muncul, cek jenis token. Untuk 404 atau 410 saat mengirim, hubungkan ulang perangkat dan salin URL baru. Untuk 502, cek konfigurasi D1, izin service account dan API FCM. Gunakan **Disconnect device** sebelum menghapus aplikasi agar entri D1 ikut terhapus.

### Diagnosis webhook

- `Invalid FIREBASE_SERVICE_ACCOUNT` berarti secret harus berisi JSON lengkap kunci service account dari Firebase Admin SDK.
- `Firebase OAuth failed` berarti Worker gagal memperoleh token Google. Periksa kunci privat, status service account dan koneksi OAuth.
- `FCM request failed` berarti permintaan ke FCM gagal atau responsnya tidak dapat dibaca.
- `FCM rejected notification` berarti FCM menolak permintaan. Periksa izin pengiriman, status Firebase Cloud Messaging API dan kesesuaian proyek perangkat.

Saat memperbarui Worker, pastikan nama target deploy sesuai dengan Worker yang melayani URL webhook. Gunakan `npx wrangler@4 deploy --name NAMA_WORKER` jika namanya berbeda dari `wrangler.toml`.
