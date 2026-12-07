import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// 不用 StrictMode：它会让 WebGL 场景 useEffect 初始化两次（创建/dispose 两个上下文），
// 对 Three.js 引擎无意义且浪费 GPU 资源。
createRoot(document.getElementById('root')!).render(<App />);
