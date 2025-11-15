# TODO: Convert Server to Socket.IO

- [x] Update package.json: Add "socket.io": "^4.7.2" dependency
- [x] Modify server.js: Integrate Socket.IO, replace polling routes with socket events, emit log updates
- [x] Update public/index.html: Add socket.io-client, replace XHR with socket listeners for logs
- [x] Update public/settings.html: Add socket.io-client, replace XHR with socket events for devices and settings
- [x] Run npm install to install new dependencies
- [x] Test server: Start server, verify real-time logs and settings updates, ensure audio stream works
