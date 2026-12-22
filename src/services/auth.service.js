const jwt = require('jsonwebtoken');
const { User, Store } = require('../models');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const ROLES = require('../constants/roles');

/**
 * Calculates distance in meters between two lat/lon points using Haversine formula
 */
const calculateDistanceInMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371e3; // Earth's radius in meters
  const toRad = (deg) => (deg * Math.PI) / 180;
  const φ1 = toRad(lat1);
  const φ2 = toRad(lat2);
  const Δφ = toRad(lat2 - lat1);
  const Δλ = toRad(lon2 - lon1);

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
};

/**
 * Authenticate user by email and password, return JWT token.
 * Enforces 500m geofence for Staff and Store Admin against their assigned store location.
 * Super Admin is exempt from geofencing and can log in from anywhere.
 */
const login = async (email, password, location = {}) => {
  // Find user by email (include password_hash for comparison)
  const user = await User.findOne({ where: { email } });

  if (!user) {
    throw new AppError('Invalid email or password.', 401);
  }

  if (user.status === 'INACTIVE') {
    throw new AppError(
      user.role === ROLES.STAFF
        ? 'Staff access disabled: Your account has been turned off by Super Admin. Please contact your administrator.'
        : 'Your account has been deactivated. Contact your administrator.',
      403
    );
  }

  // Overlap password verification with Store lookup for non-super-admins
  const storeId = user.role !== ROLES.SUPER_ADMIN ? (user.store_id || user.last_active_store_id) : null;
  const [isMatch, store] = await Promise.all([
    user.comparePassword(password),
    storeId
      ? Store.findByPk(storeId, {
          attributes: ['id', 'name', 'latitude', 'longitude', 'geofence_radius'],
        })
      : Promise.resolve(null),
  ]);

  if (!isMatch) {
    throw new AppError('Invalid email or password.', 401);
  }

  // ── Geofence Check for Staff and Store Admin (Exempt for SUPER_ADMIN) ──
  if (
    store &&
    store.latitude !== null &&
    store.longitude !== null &&
    !isNaN(Number(store.latitude)) &&
    !isNaN(Number(store.longitude))
  ) {
    const { latitude, longitude } = location;

    if (
      latitude == null ||
      longitude == null ||
      isNaN(Number(latitude)) ||
      isNaN(Number(longitude))
    ) {
      throw new AppError(
        `Location access is required for ${user.role === ROLES.STAFF ? 'Staff' : 'Admin'} login. Please enable GPS/location permissions on your browser to verify you are at ${store.name}.`,
        403
      );
    }

    const allowedRadius = store.geofence_radius || 500;
    const distance = calculateDistanceInMeters(
      Number(latitude),
      Number(longitude),
      Number(store.latitude),
      Number(store.longitude)
    );

    if (distance > allowedRadius) {
      throw new AppError(
        `Access Denied: You are ${distance}m away from ${store.name}. ${user.role === ROLES.STAFF ? 'Staff' : 'Admin'} login is only permitted within ${allowedRadius}m of the store.`,
        403
      );
    }
  }

  // Generate JWT token
  const token = generateToken(user);

  return {
    token,
    user: user.toJSON(),
  };
};

/**
 * Generate JWT token with user payload.
 */
const generateToken = (user) => {
  return jwt.sign(
    {
      id: user.id,
      store_id: user.store_id,
      role: user.role,
    },
    env.jwt.secret,
    { expiresIn: env.jwt.expiresIn }
  );
};

module.exports = { login, generateToken };
