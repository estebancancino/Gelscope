import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './context';
import './styles.css';

// La única vía al sistema es la API tipada que expone preload (contextBridge).
createRoot(document.getElementById('root')!).render(
  <AppProvider api={window.gelscope}>
    <App />
  </AppProvider>,
);
