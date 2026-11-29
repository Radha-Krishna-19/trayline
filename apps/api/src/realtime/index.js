import { Server } from 'socket.io';
import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { ACCESS_COOKIE } from '../lib/authCookies.js';
import { identify } from '../services/identity.js';

// Live updates. The server only says "order X changed"; the app then re-reads the
// order over HTTP. So permissions live in one place and no OTP is ever broadcast.

const rooms = {
  user: (orgId, id) => `user:${orgId}:${id}`,
  vendor: (orgId, id) => `vendor:${orgId}:${id}`,
  org: (orgId) => `org:${orgId}`,
};

/** Which rooms a user hears. Decided here, never requested by the client. */
export function roomsFor(user) {
  const joined = [rooms.user(user.orgId, user.id)];
  if (user.role === ROLES.ORG_ADMIN) joined.push(rooms.org(user.orgId));
  if (VENDOR_ROLES.includes(user.role) && user.vendorId) {
    joined.push(rooms.vendor(user.orgId, user.vendorId));
  }
  return joined;
}

function readCookie(header = '', name) {
  const pair = header.split(';').find((part) => part.trim().startsWith(`${name}=`));
  return pair?.trim().slice(name.length + 1);
}

export function createRealtime({ env, logger, maxPerUser = 5, recheckMs = 30_000 }) {
  let io;
  let recheckTimer;
  const connections = new Map(); // user id → number of open connections

  async function recheck(socket) {
    try {
      const { user } = await identify(socket.data.token, env);
      const same = roomsFor(user).join() === roomsFor(socket.data.user).join();
      if (!same) socket.disconnect(true); // role or vendor changed: reconnect into new rooms
    } catch {
      socket.disconnect(true);
    }
  }

  function onConnection(socket) {
    const { user, expiresAt } = socket.data;
    const id = user.id.toString();
    const open = connections.get(id) ?? 0;
    if (open >= maxPerUser) {
      socket.disconnect(true);
      return;
    }
    connections.set(id, open + 1);
    socket.join(roomsFor(user));

    const expiry = setTimeout(() => socket.disconnect(true), expiresAt.getTime() - Date.now());
    socket.on('disconnect', () => {
      clearTimeout(expiry);
      const left = connections.get(id) - 1;
      if (left > 0) connections.set(id, left);
      else connections.delete(id);
    });
    socket.emit('ready');
  }

  return {
    attach(httpServer) {
      io = new Server(httpServer, {
        path: '/api/socket.io', // under /api, where the browser sends the access cookie
        transports: ['websocket'],
        serveClient: false,
        maxHttpBufferSize: 10_000,
        allowRequest: (req, done) => done(null, env.CORS_ORIGINS.includes(req.headers.origin)),
      });

      io.use(async (socket, next) => {
        try {
          const token = readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
          socket.data = { token, ...(await identify(token, env)) };
          next();
        } catch {
          next(new Error('UNAUTHENTICATED'));
        }
      });
      io.on('connection', onConnection);

      recheckTimer = setInterval(() => {
        for (const socket of io.sockets.sockets.values()) recheck(socket);
      }, recheckMs);
      recheckTimer.unref();
    },

    /** Call only AFTER the database change is committed. */
    orderChanged(order) {
      try {
        const { orgId, vendorId, customerId, placedBy } = order;
        io?.to([
          rooms.vendor(orgId, vendorId),
          rooms.org(orgId),
          rooms.user(orgId, customerId),
          rooms.user(orgId, placedBy),
        ]).emit('order:changed', {
          orderId: order._id.toString(),
          vendorId: vendorId.toString(),
          status: order.status,
        });
      } catch (err) {
        // The order is already saved: a failed notification must not fail the request.
        logger.error({ err }, 'Live update failed');
      }
    },

    async close() {
      clearInterval(recheckTimer);
      await io?.close(); // also closes the HTTP server
    },
  };
}
