import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

const savedTheme = localStorage.getItem('nngasu.theme')
  || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = savedTheme;

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
