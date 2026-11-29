(() => {
    'use strict';

    const STORAGE_USERS = 'waypoint.demo.users';
    const STORAGE_SESSION = 'waypoint.demo.session';
    const THEME_KEY = 'waypoint.theme';
    const HISTORY_LIMIT = 40;
    let activeWatch = null;
    let hasCenteredWatch = false;
    let toastTimer = 0;
    let map;
    let marker;
    let locationCircle;
    let routeLine;
    let fenceCircle;
    let streetTiles;
    let satelliteTiles;

    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
    const safeRead = (key, fallback) => {
        try {
            const value = JSON.parse(localStorage.getItem(key) || 'null');
            return value === null ? fallback : value;
        } catch (error) {
            console.error(`Could not read local demo data (${key}).`, error);
            return fallback;
        }
    };
    const currentEmail = () => sessionStorage.getItem(STORAGE_SESSION);
    const deviceStorageKey = (email) => `waypoint.demo.devices:${email}`;
    const readDevices = (email) => {
        const devices = safeRead(deviceStorageKey(email), []);
        return Array.isArray(devices) ? devices.filter((device) => device && device.owner === email) : [];
    };
    const writeDevices = (email, devices) => localStorage.setItem(deviceStorageKey(email), JSON.stringify(devices));
    const readHistory = (email) => {
        const history = safeRead(`waypoint.demo.history:${email}`, []);
        return Array.isArray(history) ? history : [];
    };
    const readPlaces = (email) => {
        const places = safeRead(`waypoint.demo.places:${email}`, []);
        return Array.isArray(places) ? places : [];
    };

    function showNotification(message, isError = false) {
        const notification = $('#notification');
        if (!notification) return;
        notification.textContent = message;
        notification.classList.toggle('error', isError);
        notification.classList.remove('hidden');
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => notification.classList.add('hidden'), 4200);
    }

    function applyTheme(theme) {
        document.documentElement.dataset.theme = theme;
        const toggle = $('#theme-toggle');
        if (toggle) {
            const dark = theme === 'dark';
            toggle.setAttribute('aria-checked', String(dark));
            toggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
        }
    }

    function setupTheme() {
        const savedTheme = localStorage.getItem(THEME_KEY);
        applyTheme(savedTheme === 'dark' ? 'dark' : 'light');
        $('#theme-toggle')?.addEventListener('click', () => {
            const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
            localStorage.setItem(THEME_KEY, nextTheme);
            applyTheme(nextTheme);
        });
    }

    async function hashPassword(password, salt) {
        if (!window.crypto?.subtle) throw new Error('Secure password hashing is unavailable in this browser.');
        const encoder = new TextEncoder();
        const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({
            name: 'PBKDF2',
            salt: encoder.encode(salt),
            iterations: 120000,
            hash: 'SHA-256',
        }, key, 256);
        return Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, '0')).join('');
    }

    function setupAuth() {
        const registerForm = $('#register-form');
        const loginForm = $('#login-form');
        const session = currentEmail();

        if ((registerForm || loginForm) && session) {
            window.location.replace('dashboard.html');
            return;
        }

        registerForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const email = $('#email')?.value.trim().toLowerCase();
            const password = $('#password')?.value ?? '';
            if (!email || password.length < 8) {
                showNotification('Enter a valid email address and a password of at least 8 characters.', true);
                return;
            }
            const users = safeRead(STORAGE_USERS, []);
            if (!Array.isArray(users)) {
                showNotification('Local demo account data is unavailable in this browser.', true);
                return;
            }
            if (users.some((user) => user.email === email)) {
                showNotification('An account with this email already exists.', true);
                return;
            }
            try {
                const salt = crypto.randomUUID();
                const passwordHash = await hashPassword(password, salt);
                users.push({ email, salt, passwordHash });
                localStorage.setItem(STORAGE_USERS, JSON.stringify(users));
                showNotification('Demo account created. You can now sign in.');
                registerForm.reset();
                window.setTimeout(() => window.location.assign('login.html'), 800);
            } catch (error) {
                console.error('Could not create local demo account.', error);
                showNotification(error.message || 'Could not create the demo account.', true);
            }
        });

        loginForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const email = $('#email')?.value.trim().toLowerCase();
            const password = $('#password')?.value ?? '';
            const users = safeRead(STORAGE_USERS, []);
            const user = Array.isArray(users) ? users.find((entry) => entry.email === email) : null;
            if (!user || !password) {
                showNotification('Email or password is incorrect.', true);
                return;
            }
            try {
                if (await hashPassword(password, user.salt) !== user.passwordHash) {
                    showNotification('Email or password is incorrect.', true);
                    return;
                }
                sessionStorage.setItem(STORAGE_SESSION, user.email);
                window.location.assign('dashboard.html');
            } catch (error) {
                console.error('Could not verify local demo account.', error);
                showNotification(error.message || 'Could not sign in.', true);
            }
        });
    }

    function mapIcon() {
        return window.L.divIcon({
            className: 'waypoint-marker-wrap',
            html: '<span style="display:grid;width:36px;height:36px;place-items:center;border:3px solid #fff;border-radius:50% 50% 50% 8px;color:#fff;background:#ff7a00;box-shadow:0 3px 12px #0004;font-size:15px;transform:rotate(-45deg)"><span style="transform:rotate(45deg)">⌖</span></span>',
            iconSize: [36, 36],
            iconAnchor: [18, 30],
        });
    }

    function initMap() {
        const mapElement = $('#map');
        if (!mapElement || !window.L) return false;
        map = L.map(mapElement, { zoomControl: false, attributionControl: true }).setView([20, 0], 2);
        streetTiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap contributors',
        }).addTo(map);
        satelliteTiles = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 18,
            attribution: 'Imagery &copy; Esri',
        });
        routeLine = L.polyline([], { color: '#ff7a00', weight: 3, opacity: .8 }).addTo(map);
        $('#zoom-in')?.addEventListener('click', () => map.zoomIn());
        $('#zoom-out')?.addEventListener('click', () => map.zoomOut());
        $('#street-layer')?.addEventListener('click', () => {
            map.removeLayer(satelliteTiles);
            map.addLayer(streetTiles);
            $('#street-layer').classList.add('active');
            $('#satellite-layer').classList.remove('active');
        });
        $('#satellite-layer')?.addEventListener('click', () => {
            map.removeLayer(streetTiles);
            map.addLayer(satelliteTiles);
            $('#satellite-layer').classList.add('active');
            $('#street-layer').classList.remove('active');
        });
        $('#traffic-toggle')?.addEventListener('click', (event) => {
            event.currentTarget.setAttribute('aria-pressed', 'false');
            showNotification('Live traffic data needs a map provider. No traffic layer is connected in this demo.');
        });
        return true;
    }

    function formatTime(iso) {
        if (!iso) return 'Not shared yet';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return 'Not shared yet';
        return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
    }

    function selectedDevice(devices, selectedId) {
        return devices.find((device) => device.id === selectedId) || devices[0] || null;
    }

    function updateMap(device, places) {
        if (!map) return;
        const position = device?.location;
        const hasPosition = position && Number.isFinite(position.lat) && Number.isFinite(position.lng);
        $('#map-empty')?.classList.toggle('is-hidden', Boolean(hasPosition));
        if (!hasPosition) {
            marker?.remove();
            locationCircle?.remove();
            routeLine?.setLatLngs([]);
            fenceCircle?.remove();
            return;
        }
        const point = [position.lat, position.lng];
        if (!marker) marker = L.marker(point, { icon: mapIcon() }).addTo(map);
        marker.setLatLng(point).bindTooltip(device.name, { direction: 'top', offset: [0, -22] });
        if (!locationCircle) locationCircle = L.circle(point, { radius: position.accuracy || 30, color: '#ff7a00', fillColor: '#ff7a00', fillOpacity: .09, weight: 1 }).addTo(map);
        locationCircle.setLatLng(point).setRadius(Math.min(Math.max(position.accuracy || 30, 15), 250));
        const history = device.history || [];
        routeLine.setLatLngs(history.map((entry) => [entry.lat, entry.lng]));
        fenceCircle?.remove();
        const fence = places.find((place) => place.deviceId === device.id);
        if (fence) fenceCircle = L.circle([fence.lat, fence.lng], { radius: fence.radius, color: '#477ee8', fillColor: '#477ee8', fillOpacity: .08, weight: 2 }).addTo(map);
    }

    function deviceStatus(device) {
        if (device?.sharing && device.location) return 'Online';
        return device?.location ? 'Offline' : 'Not sharing';
    }

    function renderDevices(email, selectedId) {
        const devices = readDevices(email);
        const selected = selectedDevice(devices, selectedId);
        const online = devices.filter((device) => device.sharing && device.location).length;
        const places = readPlaces(email);
        $('#stat-devices').textContent = String(devices.length);
        $('#stat-online').textContent = String(online);
        $('#stat-places').textContent = String(places.length);
        $('#device-count').textContent = String(devices.length);
        $('#device-panel-caption').textContent = devices.length ? 'Only your registered devices' : 'No devices registered';
        $('#device-empty').classList.toggle('hidden', devices.length > 0);
        $('#selected-device-card').classList.toggle('hidden', !selected);
        $('#device-list').innerHTML = devices.map((device) => `
            <button class="device-list-item${device.id === selected?.id ? ' is-selected' : ''}" type="button" data-device-id="${escapeHtml(device.id)}">
                <span class="device-list-icon">${deviceIcon(device.type)}</span>
                <span class="device-list-copy"><strong>${escapeHtml(device.name)}</strong><small>${escapeHtml(device.type)} · ${deviceStatus(device)}</small></span>
                <span class="device-online-dot${device.sharing && device.location ? ' online' : ''}" aria-label="${deviceStatus(device)}"></span>
            </button>`).join('');
        $$('.device-list-item').forEach((button) => button.addEventListener('click', () => {
            if (activeWatch !== null && selected && selected.id !== button.dataset.deviceId) {
                stopSharing(email, selected.id, false);
            }
            localStorage.setItem(`waypoint.demo.selected:${email}`, button.dataset.deviceId);
            renderDashboard(email);
            map?.invalidateSize();
        }));
        const tableBody = $('#device-table-body');
        tableBody.innerHTML = devices.map((device) => `
            <tr><td><span class="table-device"><span class="table-device-icon">${deviceIcon(device.type)}</span>${escapeHtml(device.name)}</span></td>
                <td><span class="status-chip${device.sharing && device.location ? ' online' : ''}">${deviceStatus(device)}</span></td>
                <td>${device.location ? escapeHtml(formatTime(device.location.updatedAt)) : '—'}</td>
                <td>${device.location ? 'Unavailable' : '—'}</td></tr>`).join('');
        $('#table-empty').classList.toggle('hidden', devices.length > 0);
        if (selected) {
            $('#selected-name').textContent = selected.name;
            $('#selected-type').textContent = selected.type;
            $('#selected-status').textContent = deviceStatus(selected);
            $('#selected-battery').textContent = 'Unavailable';
            $('#selected-updated').textContent = selected.location ? `${selected.sharing ? 'Updated' : 'Last seen'} ${formatTime(selected.location.updatedAt)}` : 'Location is off';
            $('#tracking-toggle').textContent = selected.sharing ? 'Stop sharing' : 'Start sharing';
            $('#tracking-toggle').classList.toggle('button-primary', !selected.sharing);
            $('#tracking-toggle').classList.toggle('button-subtle', selected.sharing);
            $('.last-seen-dot')?.classList.toggle('online', Boolean(selected.sharing));
            $('#map-start-sharing')?.classList.toggle('hidden', selected.sharing);
        }
        renderHistory(email, selected);
        renderPlaces(places);
        updateMap(selected, places);
        return { devices, selected, places };
    }

    function deviceIcon(type) {
        if (type === 'Laptop') return '▱';
        if (type === 'Tablet') return '▤';
        if (type === 'Other') return '◇';
        return '▯';
    }

    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
    }

    function renderHistory(email, selected) {
        const history = readHistory(email).filter((entry) => !selected || entry.deviceId === selected.id).slice(0, 8);
        const list = $('#history-list');
        if (!history.length) {
            list.innerHTML = '<div class="history-empty"><span>◷</span><p>No location history yet.<br>Start sharing to record updates on this device.</p></div>';
            return;
        }
        list.innerHTML = history.map((entry) => `<div class="history-event"><span class="history-event-dot"></span><div><strong>${escapeHtml(entry.name)} location updated</strong><small>${escapeHtml(formatTime(entry.time))} · Accuracy ±${Math.round(entry.accuracy || 0)} m</small></div></div>`).join('');
    }

    function renderPlaces(places) {
        const list = $('#places-list');
        if (!places.length) {
            list.innerHTML = '<span class="places-empty">Add a safe place while your device is sharing its location.</span>';
            return;
        }
        list.innerHTML = places.map((place) => `<div class="place-chip"><span>◎</span><strong>${escapeHtml(place.name)}</strong><small>${Math.round(place.radius)} m</small><button type="button" data-remove-place="${escapeHtml(place.id)}" aria-label="Remove ${escapeHtml(place.name)}">×</button></div>`).join('');
        $$('[data-remove-place]').forEach((button) => button.addEventListener('click', () => {
            const updated = places.filter((place) => place.id !== button.dataset.removePlace);
            localStorage.setItem(`waypoint.demo.places:${currentEmail()}`, JSON.stringify(updated));
            renderDashboard(currentEmail());
            showNotification('Safe place removed.');
        }));
    }

    function renderDashboard(email) {
        const selectedId = localStorage.getItem(`waypoint.demo.selected:${email}`);
        const result = renderDevices(email, selectedId);
        const displayName = email.split('@')[0];
        const initial = displayName.slice(0, 1).toUpperCase() || 'W';
        $('#profile-name').textContent = displayName;
        $('#profile-avatar').textContent = initial;
        $('#top-avatar').textContent = initial;
        return result;
    }

    function appendLocation(email, device, coords) {
        const now = new Date().toISOString();
        const devices = readDevices(email);
        const current = devices.find((entry) => entry.id === device.id);
        if (!current) return;
        current.location = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, updatedAt: now };
        current.sharing = true;
        current.history = Array.isArray(current.history) ? current.history : [];
        current.history.push({ lat: coords.latitude, lng: coords.longitude, time: now });
        current.history = current.history.slice(-HISTORY_LIMIT);
        writeDevices(email, devices);
        const history = readHistory(email);
        history.unshift({ deviceId: current.id, name: current.name, time: now, accuracy: coords.accuracy });
        localStorage.setItem(`waypoint.demo.history:${email}`, JSON.stringify(history.slice(0, 60)));
        checkGeofence(email, current);
        renderDashboard(email);
        if (!hasCenteredWatch && map) {
            hasCenteredWatch = true;
            map.setView([coords.latitude, coords.longitude], 15, { animate: true });
        }
    }

    function distanceMeters(aLat, aLng, bLat, bLng) {
        const radians = (degree) => degree * Math.PI / 180;
        const dLat = radians(bLat - aLat);
        const dLng = radians(bLng - aLng);
        const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLng / 2) ** 2;
        return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
    }

    function checkGeofence(email, device) {
        const places = readPlaces(email);
        const place = places.find((entry) => entry.deviceId === device.id);
        if (!place || !device.location) return;
        const inside = distanceMeters(device.location.lat, device.location.lng, place.lat, place.lng) <= place.radius;
        if (place.inside === undefined) {
            place.inside = inside;
        } else if (place.inside !== inside) {
            place.inside = inside;
            const action = inside ? 'entered' : 'left';
            showNotification(`${device.name} ${action} ${place.name}.`);
            if ('Notification' in window && Notification.permission === 'granted') new Notification('Safe place alert', { body: `${device.name} ${action} ${place.name}.` });
        }
        localStorage.setItem(`waypoint.demo.places:${email}`, JSON.stringify(places));
    }

    function stopSharing(email, deviceId, showMessage = true) {
        if (activeWatch !== null && navigator.geolocation) navigator.geolocation.clearWatch(activeWatch);
        activeWatch = null;
        hasCenteredWatch = false;
        const devices = readDevices(email);
        const device = devices.find((entry) => entry.id === deviceId);
        if (device) {
            device.sharing = false;
            writeDevices(email, devices);
        }
        renderDashboard(email);
        if (showMessage) showNotification('Location sharing stopped. Your last saved location remains on this browser.');
    }

    function startSharing(email, device) {
        if (!navigator.geolocation) {
            showNotification('Location is not available in this browser.', true);
            return;
        }
        if (!window.isSecureContext) {
            showNotification('Location access requires HTTPS or localhost.', true);
            return;
        }
        if (activeWatch !== null) navigator.geolocation.clearWatch(activeWatch);
        hasCenteredWatch = false;
        showNotification('Your browser will ask permission before sharing begins.');
        activeWatch = navigator.geolocation.watchPosition(
            (position) => appendLocation(email, device, position.coords),
            (error) => {
                console.error('Browser location permission or update failed.', error);
                if (error.code === error.PERMISSION_DENIED) {
                    stopSharing(email, device.id, false);
                    showNotification('Location permission was denied. Nothing is being shared.', true);
                } else {
                    showNotification(error.message || 'Could not get your location.', true);
                }
            },
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
        );
        const devices = readDevices(email);
        const current = devices.find((entry) => entry.id === device.id);
        if (current) {
            current.sharing = true;
            writeDevices(email, devices);
        }
        renderDashboard(email);
    }

    function setupDeviceModal(email) {
        const modal = $('#device-modal');
        const form = $('#device-form');
        $$('[data-open-device]').forEach((button) => button.addEventListener('click', () => {
            modal.classList.remove('hidden');
            $('#device-name').focus();
        }));
        $$('[data-close-modal]').forEach((button) => button.addEventListener('click', () => modal.classList.add('hidden')));
        modal.addEventListener('click', (event) => {
            if (event.target === modal) modal.classList.add('hidden');
        });
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') modal.classList.add('hidden');
        });
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const name = $('#device-name').value.trim();
            const type = $('#device-type').value;
            if (!$('#device-consent').checked) {
                showNotification('Confirm you own the device or have the owner’s permission.', true);
                return;
            }
            if (!name) return;
            const devices = readDevices(email);
            const device = { id: crypto.randomUUID(), owner: email, name, type, sharing: false, location: null, history: [], createdAt: new Date().toISOString() };
            devices.unshift(device);
            writeDevices(email, devices);
            localStorage.setItem(`waypoint.demo.selected:${email}`, device.id);
            form.reset();
            modal.classList.add('hidden');
            renderDashboard(email);
            showNotification('Device registered. Location remains off until you start sharing.');
        });
    }

    function setupDashboard() {
        if (!$('#map')) return;
        const email = currentEmail();
        if (!email) {
            window.location.replace('login.html');
            return;
        }
        const staleDevices = readDevices(email);
        let resetStaleSharing = false;
        staleDevices.forEach((device) => {
            if (device.sharing) {
                device.sharing = false;
                resetStaleSharing = true;
            }
        });
        if (resetStaleSharing) writeDevices(email, staleDevices);
        const initialized = initMap();
        if (!initialized) showNotification('The map could not load. Check your internet connection and reload.', true);
        const initial = renderDashboard(email);
        setupDeviceModal(email);

        $('#tracking-toggle')?.addEventListener('click', () => {
            const latest = renderDashboard(email);
            if (!latest.selected) {
                showNotification('Add a device you own first.');
                return;
            }
            if (latest.selected.sharing) stopSharing(email, latest.selected.id);
            else startSharing(email, latest.selected);
        });
        $('#map-start-sharing')?.addEventListener('click', () => $('#tracking-toggle')?.click());
        $('#my-location')?.addEventListener('click', () => {
            const current = renderDashboard(email).selected;
            if (current?.location && map) map.setView([current.location.lat, current.location.lng], 15, { animate: true });
            else showNotification('Start sharing from one of your devices to show its location.');
        });
        $('#emergency-locate')?.addEventListener('click', () => {
            const current = renderDashboard(email).selected;
            if (current?.location && map) {
                map.setView([current.location.lat, current.location.lng], 16, { animate: true });
                showNotification(`${current.name}: last location updated ${formatTime(current.location.updatedAt)}.`);
            } else {
                showNotification('No location is available. Start sharing from your device to locate it.');
            }
        });
        $('#play-sound')?.addEventListener('click', () => {
            const selected = renderDashboard(email).selected;
            if (!selected) return;
            if (!window.AudioContext && !window.webkitAudioContext) {
                showNotification('Audio playback is not available in this browser.', true);
                return;
            }
            try {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                const context = new AudioContext();
                const oscillator = context.createOscillator();
                const gain = context.createGain();
                oscillator.type = 'sine';
                oscillator.frequency.value = 880;
                gain.gain.value = 0.045;
                oscillator.connect(gain);
                gain.connect(context.destination);
                oscillator.start();
                oscillator.stop(context.currentTime + 0.65);
                oscillator.onended = () => context.close();
                showNotification('Played a short sound in this browser only. Remote device ringing needs a paired device.');
            } catch (error) {
                console.error('Could not play local demo sound.', error);
                showNotification('Could not play sound in this browser.', true);
            }
        });

        const addPlace = () => {
            const selected = renderDashboard(email).selected;
            if (!selected?.location) {
                showNotification('Start sharing from a device first to set a safe place.');
                return;
            }
            const name = window.prompt('Name this safe place (for example, Home):');
            if (name === null) return;
            const cleanName = name.trim().slice(0, 40);
            if (!cleanName) {
                showNotification('Enter a name for your safe place.', true);
                return;
            }
            const places = readPlaces(email).filter((place) => place.deviceId !== selected.id);
            places.push({ id: crypto.randomUUID(), deviceId: selected.id, name: cleanName, lat: selected.location.lat, lng: selected.location.lng, radius: 250 });
            localStorage.setItem(`waypoint.demo.places:${email}`, JSON.stringify(places));
            renderDashboard(email);
            showNotification(`${cleanName} added with a 250 m radius. Alerts run while sharing is active.`);
        };
        $('#set-fence')?.addEventListener('click', addPlace);
        $('#add-place')?.addEventListener('click', addPlace);
        $('#device-menu')?.addEventListener('click', () => {
            const selected = renderDashboard(email).selected;
            if (!selected || !window.confirm(`Remove "${selected.name}" from this browser?`)) return;
            if (activeWatch !== null && selected.sharing) navigator.geolocation.clearWatch(activeWatch);
            activeWatch = null;
            writeDevices(email, readDevices(email).filter((device) => device.id !== selected.id));
            localStorage.setItem(`waypoint.demo.history:${email}`, JSON.stringify(readHistory(email).filter((entry) => entry.deviceId !== selected.id)));
            localStorage.setItem(`waypoint.demo.places:${email}`, JSON.stringify(readPlaces(email).filter((place) => place.deviceId !== selected.id)));
            localStorage.setItem(`waypoint.demo.selected:${email}`, readDevices(email)[0]?.id || '');
            renderDashboard(email);
            showNotification('Device removed from this browser.');
        });
        $('#notifications-toggle')?.addEventListener('click', async (event) => {
            if (!('Notification' in window)) {
                showNotification('Browser notifications are not supported here.', true);
                return;
            }
            try {
                const permission = await Notification.requestPermission();
                event.currentTarget.textContent = permission === 'granted' ? 'Notifications enabled' : 'Enable notifications';
                showNotification(permission === 'granted' ? 'Browser alerts enabled while this dashboard is open.' : 'Browser notifications were not enabled.');
            } catch (error) {
                console.error('Could not request notification permission.', error);
                showNotification('Could not enable browser notifications.', true);
            }
        });
        $$('[data-logout]').forEach((button) => button.addEventListener('click', (event) => {
            event.preventDefault();
            if (activeWatch !== null) {
                const activeDevice = readDevices(email).find((device) => device.sharing);
                if (activeDevice) stopSharing(email, activeDevice.id, false);
                else navigator.geolocation.clearWatch(activeWatch);
                activeWatch = null;
            }
            sessionStorage.removeItem(STORAGE_SESSION);
            window.location.assign('login.html');
        }));
        $('#mobile-menu')?.addEventListener('click', (event) => {
            const sidebar = $('#sidebar');
            const isOpen = sidebar.classList.toggle('is-open');
            event.currentTarget.setAttribute('aria-expanded', String(isOpen));
        });
        $$('.side-link[href^="#"]').forEach((link) => link.addEventListener('click', () => {
            $$('.side-link').forEach((entry) => entry.classList.remove('is-active'));
            link.classList.add('is-active');
            $('#sidebar').classList.remove('is-open');
            $('#mobile-menu')?.setAttribute('aria-expanded', 'false');
        }));
        if (initial.selected?.location && map) map.setView([initial.selected.location.lat, initial.selected.location.lng], 14);
        window.addEventListener('pagehide', () => {
            if (activeWatch !== null && navigator.geolocation) {
                navigator.geolocation.clearWatch(activeWatch);
                const devices = readDevices(email);
                devices.forEach((device) => { device.sharing = false; });
                writeDevices(email, devices);
                activeWatch = null;
                hasCenteredWatch = false;
            }
        });
        window.addEventListener('pageshow', (event) => {
            if (event.persisted) {
                renderDashboard(email);
                map?.invalidateSize();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        setupTheme();
        setupAuth();
        setupDashboard();
        $$('[data-logout]').filter((button) => !$('#map')).forEach((button) => button.addEventListener('click', (event) => {
            event.preventDefault();
            sessionStorage.removeItem(STORAGE_SESSION);
            window.location.assign('login.html');
        }));
    });
})();
