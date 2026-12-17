const standalone = matchMedia('(display-mode: standalone)');
const button = document.createElement('button');
button.type = 'button';
button.className = 'secondary';
button.textContent = 'Install app';
document.querySelector('.mast-tools').prepend(button);

let pending;
let installed = false;
function updateButton() {
  button.hidden = !window.isSecureContext || installed || standalone.matches ||
    navigator.standalone || (!pending && !navigator.maxTouchPoints);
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
