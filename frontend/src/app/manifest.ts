import type { MetadataRoute } from 'next';
import icon192 from '@/assets/icon-192.png';
import icon512 from '@/assets/icon-512.png';
import maskable from '@/assets/icon-maskable.png';
/** Lets people install the system as an app from the browser. iPhones need that before they allow push messages. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/', name: 'Gate Pass Management System', short_name: 'Gate Pass', description: 'Ask for a gate pass, get it approved, and show it at the gate.', start_url: '/', scope: '/', display: 'standalone', background_color: '#f2f3f5', theme_color: '#f2f3f5',
    // Browsers only offer to install when a square picture of a known size is listed.
    icons: [{ src: icon192.src, sizes: '192x192', type: 'image/png' }, { src: icon512.src, sizes: '512x512', type: 'image/png' }, { src: maskable.src, sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
  };
}
