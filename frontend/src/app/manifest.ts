import type { MetadataRoute } from 'next';
/** Lets people add the system to the home screen. iPhones need that before they allow push messages. */
export default function manifest(): MetadataRoute.Manifest {
  return { name: 'Gate Pass Management System', short_name: 'Gate passes', start_url: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#0f2a43', icons: [{ src: '/api/v1/branding/logo', sizes: 'any' }] };
}
