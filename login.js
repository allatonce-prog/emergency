/*
  login.js
  Direct login system for iALERT Pantukan
  - Automatically detects role based on username
  - User role: Can report emergencies
  - Admin role: Can monitor all emergencies in real-time
*/

'use strict';

// --- Configuration ---
const USER_CREDENTIALS = {
  user: { password: 'user123', role: 'user' },
  admin: { password: 'admin123', role: 'admin' }
};

// --- DOM ---
const loginForm = document.getElementById('loginForm');
const username = document.getElementById('username');
const password = document.getElementById('password');
const feedback = document.getElementById('feedback');
const forgotPasswordBtn = document.getElementById('forgotPasswordBtn');
const forgotPasswordModal = document.getElementById('forgotPasswordModal');
const closeModalBtn = document.getElementById('closeModalBtn');
const forgotPasswordForm = document.getElementById('forgotPasswordForm');
const resetEmail = document.getElementById('resetEmail');

// --- Functions ---
function setFeedback(msg, tone = 'muted') {
  feedback.textContent = msg;
  feedback.style.color = tone === 'ok' ? '#baf6cf' : tone === 'warn' ? '#ffd28f' : tone === 'err' ? '#ffb3c2' : '';
}

function authenticate(username, password) {
  const user = USER_CREDENTIALS[username];
  
  if (!user) {
    setFeedback('Invalid username', 'err');
    return false;
  }
  
  if (user.password !== password) {
    setFeedback('Invalid password', 'err');
    return false;
  }
  
  return user;
}

function login(username, role) {
  // Store session
  sessionStorage.setItem('ialert_user', username);
  sessionStorage.setItem('ialert_role', role);
  sessionStorage.setItem('ialert_login_time', Date.now().toString());
  
  setFeedback('Login successful...', 'ok');
  
  // Redirect based on role
  setTimeout(() => {
    if (role === 'admin') {
      window.location.href = './admin.html';
    } else {
      window.location.href = './index.html';
    }
  }, 500);
}

function checkExistingSession() {
  const user = sessionStorage.getItem('ialert_user');
  const role = sessionStorage.getItem('ialert_role');
  const loginTime = sessionStorage.getItem('ialert_login_time');
  
  if (user && role && loginTime) {
    // Check if session is still valid (24 hours)
    const now = Date.now();
    const sessionAge = now - parseInt(loginTime);
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours
    
    if (sessionAge < maxAge) {
      // Redirect to appropriate page
      if (role === 'admin') {
        window.location.href = './admin.html';
      } else {
        window.location.href = './index.html';
      }
      return;
    }
  }
  
  // Clear expired session
  sessionStorage.clear();
}

// --- Event Listeners ---
loginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  
  const usernameValue = username.value.trim();
  const passwordValue = password.value.trim();
  
  if (!usernameValue) {
    setFeedback('Please enter username', 'warn');
    username.focus();
    return;
  }
  
  if (!passwordValue) {
    setFeedback('Please enter password', 'warn');
    password.focus();
    return;
  }
  
  // Show loading state
  const loginBtn = loginForm.querySelector('.login-btn');
  
  loginBtn.disabled = true;
  loginBtn.textContent = 'Logging in...';
  
  // Simulate authentication delay for better UX
  setTimeout(() => {
    const user = authenticate(usernameValue, passwordValue);
    if (user) {
      login(usernameValue, user.role);
    } else {
      // Reset loading state
      loginBtn.disabled = false;
      loginBtn.textContent = 'Login';
    }
  }, 800);
});

// --- Initialize ---
checkExistingSession();
username.focus();

// --- Modal Functions ---
function showModal() {
  forgotPasswordModal.classList.add('show');
  resetEmail.focus();
}

function hideModal() {
  forgotPasswordModal.classList.remove('show');
  forgotPasswordForm.reset();
  resetEmail.value = '';
}

function showForgotPasswordFeedback(msg, tone = 'ok') {
  setFeedback(msg, tone);
  setTimeout(() => {
    hideModal();
  }, 3000);
}

// --- Event Listeners ---
loginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  
  const usernameValue = username.value.trim();
  const passwordValue = password.value.trim();
  
  if (!usernameValue) {
    setFeedback('Please enter username', 'warn');
    username.focus();
    return;
  }
  
  if (!passwordValue) {
    setFeedback('Please enter password', 'warn');
    password.focus();
    return;
  }
  
  // Show loading state
  const loginBtn = loginForm.querySelector('.login-btn');
  
  loginBtn.disabled = true;
  loginBtn.textContent = 'Logging in...';
  
  // Simulate authentication delay for better UX
  setTimeout(() => {
    const user = authenticate(usernameValue, passwordValue);
    if (user) {
      login(usernameValue, user.role);
    } else {
      // Reset loading state
      loginBtn.disabled = false;
      loginBtn.textContent = 'Login';
    }
  }, 800);
});

// Forgot password functionality
forgotPasswordBtn.addEventListener('click', showModal);

closeModalBtn.addEventListener('click', hideModal);

forgotPasswordModal.addEventListener('click', (e) => {
  if (e.target === forgotPasswordModal) {
    hideModal();
  }
});

forgotPasswordForm.addEventListener('submit', (e) => {
  e.preventDefault();
  
  const emailValue = resetEmail.value.trim();
  
  if (!emailValue) {
    setFeedback('Please enter your username or email address', 'warn');
    resetEmail.focus();
    return;
  }
  
  // Show loading state
  const resetBtn = forgotPasswordForm.querySelector('.reset-btn');
  resetBtn.disabled = true;
  resetBtn.textContent = 'Sending...';
  
  // Simulate sending reset instructions
  setTimeout(() => {
    // Check if the username/email exists in our user database
    const user = USER_CREDENTIALS[emailValue];
    
    if (user) {
      showForgotPasswordFeedback(`Password reset instructions sent to ${emailValue}`, 'ok');
    } else {
      showForgotPasswordFeedback('Username not found. Please check your credentials.', 'err');
    }
    
    // Reset button state
    resetBtn.disabled = false;
    resetBtn.textContent = 'Send Reset Instructions';
  }, 1500);
});
