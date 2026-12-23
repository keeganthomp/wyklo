// Show the page once, in its own font. A slow or blocked font never holds it back for long.
Promise.race([document.fonts.load('1em Inter'), new Promise((done) => setTimeout(done, 1500))])
  .catch(() => {})
  .then(() => document.documentElement.classList.add('ready'))
