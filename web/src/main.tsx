import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';
import { SfArea, ToastProvider } from './ui';
import './app.css';
import { App } from './App';
import { BrokenProgram } from './parts/broken';

const router = createBrowserRouter([{ path: '*', element: <App />, errorElement: <BrokenProgram /> }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SfArea className="es"><ToastProvider><RouterProvider router={router} /></ToastProvider></SfArea>
  </StrictMode>,
);
