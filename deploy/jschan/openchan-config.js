'use strict';
// OpenChan overrides for jschan's global settings. Run from the jschan root
// (`node openchan-config.js`) after `gulp reset`, then rebuild with `npx gulp`.
// Idempotent: deep-merges into the existing settings document.

const Mongo = require(__dirname + '/db/db.js');

const HOSTS = ['openchan.app', 'www.openchan.app', 'ochan.app', 'www.ochan.app'];

const OVERRIDES = {
	meta: { siteName: 'OpenChan', url: 'https://openchan.app' },
	secureCookies: true,
	refererCheck: true,
	allowedHosts: HOSTS,
	ipHeader: 'x-real-ip', // synthetic pseudonymous IPv6 set by openchan-gate
	countryCodeHeader: 'x-country-code', // only XX or T1 (anonymizer)
	dontStoreRawIps: true,
	blockBypass: { enabled: false, forceAnonymizers: true, expireAfterUses: 50, expireAfterTime: 86400000, bypassDnsbl: false },
	dnsbl: { enabled: false },
	enableWebring: false,
	captchaOptions: { type: 'text' },
	boardDefaults: { theme: 'openchan', codeTheme: 'github', hideBanners: true, allowedFileTypes: { animatedImage: true, image: true, video: true, audio: true, other: true } },
	// what boards take besides pictures, sound and video. The app sends every kind of code and
	// text as text/plain; the gate serves all of these as inert downloads (RE_UPLOAD in main.rs)
	otherMimeTypes: ['text/plain', 'application/pdf', 'model/gltf-binary', 'model/stl', 'font/ttf', 'font/otf', 'font/woff2'],
	thumbSize: 360, // larger thumbnails for the masonry catalog
	globalAnnouncement: {
		markdown: 'OpenChan pilot. Illegal content is removed and reported; everything else is up to each board. Removals are logged publicly.',
		raw: 'OpenChan pilot. Illegal content is removed and reported; everything else is up to each board. Removals are logged publicly.',
	},
};

function merge(target, src) {
	for (const [k, v] of Object.entries(src)) {
		if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
			merge(target[k], v);
		} else {
			target[k] = v;
		}
	}
	return target;
}

(async () => {
	await Mongo.connect();
	const current = await Mongo.getConfig();
	if (!current) {
		throw new Error('no globalsettings document: run `npx gulp reset` first');
	}
	await Mongo.setConfig(merge(current, OVERRIDES));

	// Pilot: anonymous visitors may not create boards (staff create them; reopen
	// later in Global Management → Roles by granting CREATE_BOARD to ANON).
	const Permission = require(__dirname + '/lib/permission/permission.js');
	const { Permissions } = require(__dirname + '/lib/permission/permissions.js');
	const roles = Mongo.db.collection('roles');
	const anon = await roles.findOne({ name: 'ANON' });
	if (anon) {
		const p = new Permission(anon.permissions.toString('base64'));
		p.set(Permissions.CREATE_BOARD, false);
		await roles.updateOne({ _id: anon._id }, { $set: { permissions: Mongo.Binary(p.array) } });
	}

	// existing boards follow the OpenChan theme (owners can still pick another)
	await Mongo.db.collection('boards').updateMany(
		{ 'settings.theme': { $in: ['yotsuba-b', 'yotsuba'] } },
		{ $set: { 'settings.theme': 'openchan', 'settings.codeTheme': 'github' } },
	);
	await Mongo.db.collection('boards').updateMany({}, { $set: { 'settings.allowedFileTypes.audio': true, 'settings.allowedFileTypes.other': true } });
	// boards without their own banners shouldn't show jschan's placeholder
	await Mongo.db.collection('boards').updateMany(
		{ $or: [{ banners: { $size: 0 } }, { banners: { $exists: false } }] },
		{ $set: { 'settings.hideBanners': true } },
	);

	console.log('openchan config applied');
	await Mongo.client.close();
	process.exit(0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
