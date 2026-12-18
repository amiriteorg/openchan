import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.openchan.ochan',
  appName: 'OpenChan',
  webDir: 'dist',
  server: {
    // http://localhost keeps requests to LAN/emulator HTTP servers free of mixed-content blocks.
    androidScheme: 'http',
    // The bundled UI talks to the user's OpenChan server (often a LAN/emulator
    // HTTP address such as http://10.0.2.2:5173), so allow cleartext requests.
    cleartext: true,
  },
  android: {
    backgroundColor: '#f6f4ef',
    allowMixedContent: true,
  },
};

export default config;
