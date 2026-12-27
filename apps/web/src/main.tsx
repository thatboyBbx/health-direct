import React from 'react';
import { createRoot } from 'react-dom/client';
import { staffTest } from './api';
import { App } from './App';
import './style.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode>{staffTest && <div className="test-notice">Staff test site. Use sample orders, patients and stock only.</div>}<App/></React.StrictMode>);
