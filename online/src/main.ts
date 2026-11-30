import './styles/app.css';
import { createBackend } from './core/backend';
import { externalChange, startApp } from './ui/app';

const { backend, storage } = createBackend();
storage.onExternalChange(() => void externalChange());
void startApp(backend);
