const standalone = matchMedia('(display-mode: standalone)');
const button = document.querySelector('#install-app');

let pending;
let installed = false;
function updateButton() {
  const installedHere = installed || standalone.matches || navigator.standalone;
  button.hidden = !window.isSecureContext || installedHere;
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  pending = event;
  updateButton();
});
window.addEventListener('appinstalled', () => {
  installed = true;
  updateButton();
});
standalone.addEventListener('change', updateButton);
button.addEventListener('click', async () => {
  if (!pending) return document.querySelector('#install-help').showModal();
  const prompt = pending;
  pending = undefined;
  try {
    await prompt.prompt();
  } catch {
    document.querySelector('#install-help').showModal();
  }
  updateButton();
});
updateButton();
