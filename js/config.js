// Konfigurasi publik aplikasi.
// CATATAN: Firebase apiKey BUKAN rahasia (memang dirancang publik). Keamanan data dijaga oleh
// firestore.rules + storage.rules dan pembatasan API key (lihat README.md bagian "Keamanan").
export const FIREBASE_CONFIG = Object.freeze({
  apiKey: 'AIzaSyDtNwgY0OKopsnevz8HD6f9NSmLLzw9YhY',
  authDomain: 'riannncollege.firebaseapp.com',
  projectId: 'riannncollege',
  storageBucket: 'riannncollege.firebasestorage.app',
  messagingSenderId: '108800265574',
  appId: '1:108800265574:web:5199261f89d9c863d10ca7',
  measurementId: 'G-752BED0DNS'
});

// Harus sama dengan path di firestore.rules
export const APP_ID = 'powder-app';

export const TRASH_TTL = 30 * 24 * 60 * 60 * 1000;

export const LIMITS = Object.freeze({
  MAX_FILE_BYTES: 25 * 1024 * 1024,
  MAX_VIDEO_BYTES: 100 * 1024 * 1024,
  LOCAL_FALLBACK_BYTES: 350 * 1024
});

export const COLORS = [
  { id: 'blue', solid: '#006FFD', bg: 'rgba(0,111,253,.13)', text: '#006FFD' },
  { id: 'purple', solid: '#BF5AF2', bg: 'rgba(191,90,242,.13)', text: '#BF5AF2' },
  { id: 'green', solid: '#298267', bg: 'rgba(41,130,103,.13)', text: '#298267' },
  { id: 'amber', solid: '#E86339', bg: 'rgba(232,99,57,.13)', text: '#E86339' }
];

export const ID_HOLIDAYS = {
  '2026-12-25': 'Hari Raya Natal',
  '2027-01-01': 'Tahun Baru 2027 Masehi',
  '2027-01-16': 'Isra Mikraj Nabi Muhammad SAW',
  '2027-02-06': 'Tahun Baru Imlek 2578',
  '2027-03-08': 'Hari Suci Nyepi',
  '2027-03-10': 'Hari Raya Idul Fitri 1448 H',
  '2027-03-11': 'Hari Raya Idul Fitri 1448 H',
  '2027-03-26': 'Wafat Yesus Kristus',
  '2027-05-01': 'Hari Buruh Internasional',
  '2027-05-06': 'Kenaikan Yesus Kristus',
  '2027-05-17': 'Hari Raya Idul Adha 1448 H',
  '2027-05-20': 'Hari Raya Waisak 2571',
  '2027-06-01': 'Hari Lahir Pancasila',
  '2027-06-06': 'Tahun Baru Islam 1449 H',
  '2027-08-15': 'Maulid Nabi Muhammad SAW',
  '2027-08-17': 'Hari Kemerdekaan RI',
  '2027-12-25': 'Hari Raya Natal'
};
