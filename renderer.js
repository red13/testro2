const button = document.getElementById('interactive-btn');

button.addEventListener('click', () => {
  const messages = ['Awesome!', 'Electron Rocks!', 'You Clicked It!', 'Keep Coding!', 'Magic Happens!'];
  const randomMessage = messages[Math.floor(Math.random() * messages.length)];
  
  button.innerText = randomMessage;
  
  // Simple ripple animation effect
  button.style.transform = 'scale(1.1)';
  setTimeout(() => {
    button.style.transform = 'scale(1.05)'; // Hover state size
  }, 150);
});
