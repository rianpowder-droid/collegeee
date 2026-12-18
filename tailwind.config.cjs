/** @type {import("tailwindcss").Config} */
module.exports = {
      content: ['./index.html', './js/**/*.js'],
  darkMode: 'class',
      theme: {
        extend: {
          fontFamily: { sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'] },
          colors: {
            accent: '#006FFD',
            accent2: '#2897FF',
            ok: '#298267',
            warn: '#E86339',
            err: '#ED3241'
          }
        }
      }
    };
