const publicErrors = require('./publicErrors');
const openItems = require('./openItems');
const comboOrders = require('./comboOrders');
const express = require('express');
const cors = require('cors');
const sql = require('mssql');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');

// The packaged Windows x64 build includes the matching edge-js native addon.
// DLLs loaded by .NET itself must remain on the real filesystem, outside the
// pkg snapshot. Service working directories are not reliable for this purpose.
if (process.pkg && process.platform === 'win32') {
  process.env.EDGE_NATIVE = path.join(
    __dirname, 'node_modules', 'edge-js', 'lib', 'native', 'win32', 'x64',
    '24', 'edge_nativeclr.node'
  );
}
const edge = require('edge-js');
const app = express();

const configDirectory = process.pkg ? path.dirname(process.execPath) : __dirname;
const dllPath = path.join(configDirectory, 'DbProtector.dll');
if (!fs.existsSync(dllPath)) {
  throw new Error(`[Config] DbProtector.dll was not found at ${dllPath}`);
}


const loadConfigFromDLL = edge.func({
    assemblyFile: dllPath,
    typeName: 'Startup',
    methodName: 'LoadConfig'
});


const sysConfig = loadConfigFromDLL(null, true);

const corsOptions = {
  origin: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use('/api', publicErrors.middleware);

app.get('/test', (_req, res) => {
  res.json({
    ok: true,
    message: 'Backend is reachable from the network.',
    timestamp: new Date().toISOString(),
  });
});

// This indicates the first successful connection, not ongoing DB health.
let dbStartupReady = false;
app.get('/startup-ready', (_req, res) => {
  return res.status(dbStartupReady ? 200 : 503).json({
    database: dbStartupReady ? 'ready' : 'connecting',
  });
});

// Fail quickly while startup retries run rather than accumulating requests.
app.use('/api', (_req, res, next) => {
  if (!dbStartupReady) {
    return res.status(503).json({
      message: 'Database is starting. Please try again.',
    });
  }
  next();
});


/**
 * The foreground app calls this endpoint every few seconds. `afterId` makes
 * the request cheap: only new queue records for that approved device are sent.
 */
app.get('/api/notifications', async (req, res) => {
  try {
    const deviceId = String(req.query.deviceId ?? '').trim();
    const parsedAfterId = Number(req.query.afterId ?? 0);
    const afterId = Number.isFinite(parsedAfterId) ? Math.max(0, Math.floor(parsedAfterId)) : 0;
    if (!deviceId) {
      return res.status(400).json({ ok: false, message: 'deviceId is required.' });
    }

    const pool = await poolPromise;
    const result = await pool.request()
      .input('DeviceId', sql.NVarChar(128), deviceId)
      .input('AfterId', sql.BigInt, afterId)
      .query(`
        SELECT TOP (100)
          NotificationId, TargetDeviceId, NotificationType, NotificationKind,
          StatusCode, Title, Message, TableNo, InvoiceNo, ItemCode,
          CreatedAt, ExpiresAt
        FROM dbo.Tbl_AppNotifications WITH (NOLOCK)
        WHERE (TargetDeviceId = @DeviceId OR TargetDeviceId = N'*')
          AND NotificationId > @AfterId
          AND (ExpiresAt IS NULL OR ExpiresAt > SYSDATETIME())
        ORDER BY NotificationId ASC
      `);

    const notifications = result.recordset ?? [];
    const itemsByNotification = new Map();
    if (notifications.length > 0) {
      const itemRequest = pool.request();
      const parameterNames = notifications.map((notification, index) => {
        const name = `notificationId${index}`;
        itemRequest.input(name, sql.BigInt, notification.NotificationId);
        return `@${name}`;
      });
      const itemResult = await itemRequest.query(`
        SELECT
          NotificationId,
          LTRIM(RTRIM(ItemCode)) AS ItemCode,
          ItemName,
          CAST(Quantity AS float) AS Quantity,
          ItemRemarks,
          LTRIM(RTRIM(ItemType)) AS ItemType
        FROM dbo.Tbl_AppNotificationItems WITH (NOLOCK)
        WHERE NotificationId IN (${parameterNames.join(', ')})
        ORDER BY NotificationItemId ASC
      `);
      for (const item of itemResult.recordset ?? []) {
        const key = String(item.NotificationId);
        const current = itemsByNotification.get(key) ?? [];
        current.push(item);
        itemsByNotification.set(key, current);
      }
    }

    return res.json({
      ok: true,
      notifications: notifications.map((notification) => ({
        ...notification,
        Items: itemsByNotification.get(String(notification.NotificationId)) ?? [],
      })),
    });
  } catch (error) {
    console.log('[Notifications] fetch error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// Permanently clear delivered notifications from SQL when a user opens or
// dismisses them. Child rows must be removed first because notification items
// have a foreign-key reference to their notification header.
const deleteNotificationsForDevice = async ({ deviceId, notificationId = null }) => {
  const pool = await poolPromise;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const headerRequest = new sql.Request(transaction);
    headerRequest.input('DeviceId', sql.NVarChar(128), deviceId);
    let matchingWhere = "(TargetDeviceId = @DeviceId OR TargetDeviceId = N'*')";
    if (notificationId !== null) {
      headerRequest.input('NotificationId', sql.BigInt, notificationId);
      matchingWhere += ' AND NotificationId = @NotificationId';
    }
    const matched = await headerRequest.query(`
      SELECT NotificationId
      FROM dbo.Tbl_AppNotifications WITH (UPDLOCK, HOLDLOCK)
      WHERE ${matchingWhere}
    `);
    const ids = (matched.recordset ?? []).map((row) => Number(row.NotificationId)).filter(Number.isFinite);
    if (ids.length > 0) {
      const itemRequest = new sql.Request(transaction);
      const itemParameters = ids.map((id, index) => {
        const name = `notificationId${index}`;
        itemRequest.input(name, sql.BigInt, id);
        return `@${name}`;
      });
      await itemRequest.query(`
        DELETE FROM dbo.Tbl_AppNotificationItems
        WHERE NotificationId IN (${itemParameters.join(', ')})
      `);

      const notificationRequest = new sql.Request(transaction);
      const notificationParameters = ids.map((id, index) => {
        const name = `notificationId${index}`;
        notificationRequest.input(name, sql.BigInt, id);
        return `@${name}`;
      });
      await notificationRequest.query(`
        DELETE FROM dbo.Tbl_AppNotifications
        WHERE NotificationId IN (${notificationParameters.join(', ')})
      `);
    }
    await transaction.commit();
    return ids.length;
  } catch (error) {
    try { await transaction.rollback(); } catch (_) {}
    throw error;
  }
};

app.delete('/api/notifications/clear', async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId ?? req.query?.deviceId ?? '').trim();
    if (!deviceId) return res.status(400).json({ ok: false, message: 'deviceId is required.' });
    const deletedCount = await deleteNotificationsForDevice({ deviceId });
    return res.json({ ok: true, deletedCount });
  } catch (error) {
    console.log('[Notifications] clear-all error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

app.delete('/api/notifications/:notificationId', async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId ?? req.query?.deviceId ?? '').trim();
    const notificationId = Number(req.params?.notificationId);
    if (!deviceId) return res.status(400).json({ ok: false, message: 'deviceId is required.' });
    if (!Number.isSafeInteger(notificationId) || notificationId <= 0) {
      return res.status(400).json({ ok: false, message: 'A valid notificationId is required.' });
    }
    const deletedCount = await deleteNotificationsForDevice({ deviceId, notificationId });
    if (deletedCount === 0) return res.status(404).json({ ok: false, message: 'Notification was not found for this device.' });
    return res.json({ ok: true, deletedCount });
  } catch (error) {
    console.log('[Notifications] clear-one error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// Optional LAN-only helper for Kitchen/administration integrations. The kitchen
// may also INSERT directly into Tbl_AppNotifications instead.
app.post('/api/notifications', async (req, res) => {
  try {
    const deviceId = String(req.body?.targetDeviceId ?? req.body?.deviceId ?? '').trim();
    const title = String(req.body?.title ?? '').trim();
    const message = String(req.body?.message ?? '').trim();
    const notificationType = String(req.body?.notificationType ?? 'general').trim().slice(0, 40) || 'general';
    if (!deviceId || !title || !message) {
      return res.status(400).json({ ok: false, message: 'targetDeviceId, title and message are required.' });
    }

    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      // IT is a latest-state notification. A new availability message replaces
      // old IT messages in SQL as well as in the mobile inbox.
      if (notificationType.toUpperCase() === 'IT') {
        await new sql.Request(transaction).query(`
          DELETE ni
          FROM dbo.Tbl_AppNotificationItems ni
          INNER JOIN dbo.Tbl_AppNotifications n ON n.NotificationId = ni.NotificationId
          WHERE UPPER(LTRIM(RTRIM(n.NotificationType))) = 'IT';
          DELETE FROM dbo.Tbl_AppNotifications
          WHERE UPPER(LTRIM(RTRIM(NotificationType))) = 'IT';
        `);
      }

      const result = await new sql.Request(transaction)
        .input('DeviceId', sql.NVarChar(128), deviceId)
        .input('Type', sql.NVarChar(40), notificationType)
        .input('Title', sql.NVarChar(160), title.slice(0, 160))
        .input('Message', sql.NVarChar(500), message.slice(0, 500))
        .input('TableNo', sql.NVarChar(50), String(req.body?.tableNo ?? '').trim() || null)
        .input('InvoiceNo', sql.NVarChar(50), String(req.body?.invoiceNo ?? '').trim() || null)
        .input('ItemCode', sql.NVarChar(50), String(req.body?.itemCode ?? '').trim() || null)
        .input('NotificationKind', sql.NVarChar(50), String(req.body?.notificationKind ?? '').trim() || null)
        .input('StatusCode', sql.NVarChar(10), String(req.body?.statusCode ?? '').trim() || null)
        .query(`
          INSERT INTO dbo.Tbl_AppNotifications
            (TargetDeviceId, NotificationType, NotificationKind, StatusCode, Title, Message, TableNo, InvoiceNo, ItemCode)
          OUTPUT INSERTED.NotificationId, INSERTED.CreatedAt
          VALUES (@DeviceId, @Type, @NotificationKind, @StatusCode, @Title, @Message, @TableNo, @InvoiceNo, @ItemCode)
        `);
      await transaction.commit();
      return res.status(201).json({ ok: true, notification: result.recordset?.[0] ?? null });
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      throw error;
    }
  } catch (error) {
    console.log('[Notifications] insert error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});


const dbConfig = {
  user: sysConfig.DB_USER,
  password: sysConfig.DB_PASS,
  server: sysConfig.DB_SERVER,
  database: sysConfig.DB_NAME,
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
    requestTimeout: 90000,  // 90 s — /api/menu/items fetches ItemPicMob blobs
  },
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
};


const remarksDbConfig = {
  user: sysConfig.REMARKS_DB_USER || sysConfig.DB_USER,
  password: sysConfig.REMARKS_DB_PASS || sysConfig.DB_PASS,
  server: sysConfig.REMARKS_DB_SERVER || sysConfig.DB_SERVER,
  database: sysConfig.REMARKS_DB_NAME || sysConfig.DB_NAME,
  options: {
    encrypt: false,
    trustServerCertificate: true,
    enableArithAbort: true,
  },
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
};


const JWT_SECRET_KEY = sysConfig.JWT_SECRET;

const poolPromise = (async () => {
  let retryDelay = 5000;

  while (true) {
    let pool;
    try {
      pool = new sql.ConnectionPool(dbConfig);
      pool.on('error', (err) => {
        console.error('[MSSQL] Pool error:', err.code || '', err.message);
      });
      await pool.connect();
      pool.__connected = true;
      dbStartupReady = true;
      console.log('[MSSQL] Connected successfully.');
      return pool;
    } catch (err) {
      console.error(
        `[MSSQL] Connection failed. Retrying in ${retryDelay / 1000}s:`,
        err?.message || String(err)
      );
      if (pool) {
        try { await pool.close(); } catch (_) {}
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }
})();

// ─── KDS/BDS business-date and timestamp helpers ─────────────────────────────
// Tbl_KOTBOTHeder declares PlacedTime, ProStarted and ProDone as
// `datetime NOT NULL`, so the POS stores "not reached yet" as the datetime zero
// value (1900-01-01) instead of NULL. Those values must never reach a board:
// they make every card look decades old and they overflow DATEDIFF(SECOND, ...)
// (which returns int) inside the status update.
const KDS_LEGACY_DATETIME_SQL = "'20000101'";
// DONE column window defaults. The display sends ?doneMinutes= from its own
// System Setting; these values only guard the API.
const KDS_DONE_WINDOW_DEFAULT = 30;
const KDS_DONE_WINDOW_MAX_MINUTES = 24 * 60;
const KDS_DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// SQL Server datetime carries no timezone. The POS writes Sri Lankan wall-clock
// values, so a raw datetime handed to JS Date is read as UTC by the mssql
// driver and every card shifts by 5h30m. Render the wall clock as text and
// append the real offset: JSON/JS Date then parse the exact instant.
const KDS_MAX_TZ_OFFSET_HOURS = 14;
const KDS_TIMEZONE_OFFSET = (() => {
  const raw = String(process.env.KDS_TZ_OFFSET ?? '+05:30').trim();
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(raw);
  if (!match) return '+05:30';
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (!(hours <= KDS_MAX_TZ_OFFSET_HOURS) || !(minutes < 60)) return '+05:30';
  // The business date is derived with the same offset, so it must stay in sync.
  return raw;
})();
// The date fallback below must use the same offset as the timestamps.
const KDS_TZ_OFFSET_MS = (() => {
  const sign = KDS_TIMEZONE_OFFSET.startsWith('-') ? -1 : 1;
  const [hours, minutes] = KDS_TIMEZONE_OFFSET.slice(1).split(':').map(Number);
  return sign * ((hours * 60) + minutes) * 60 * 1000;
})();

/** Wall-clock text + offset for a datetime column, NULL for legacy zero dates. */
const kdsIsoTimestamp = (column) => `CASE WHEN ${column} >= ${KDS_LEGACY_DATETIME_SQL}
            THEN CONVERT(varchar(19), ${column}, 126) + N'${KDS_TIMEZONE_OFFSET}' END`;

/** Arrival time: the recorded PlacedTime, otherwise the KOT/BOT print stamp. */
const KDS_EFFECTIVE_PLACED_SQL = (alias = 'k') =>
  `CASE WHEN ${alias}.PlacedTime >= ${KDS_LEGACY_DATETIME_SQL} THEN ${alias}.PlacedTime ELSE ${alias}.KBDate END`;

/** Same arrival time, rendered as wall-clock text + offset (NULL when legacy). */
const kdsEffectivePlacedIso = (alias = 'k') => `CASE
            WHEN ${alias}.PlacedTime >= ${KDS_LEGACY_DATETIME_SQL}
              THEN CONVERT(varchar(19), ${alias}.PlacedTime, 126) + N'${KDS_TIMEZONE_OFFSET}'
            WHEN ${alias}.KBDate >= ${KDS_LEGACY_DATETIME_SQL}
              THEN CONVERT(varchar(19), ${alias}.KBDate, 126) + N'${KDS_TIMEZONE_OFFSET}'
            END`;

/** SQL Server 2008 has no TRY_CONVERT: style 120 renders a datetime as text. */
const kdsDayKeySql = (column) => `CONVERT(varchar(10), ${column}, 120)`;

/** Today in Sri Lanka, used only when the POS business date is unavailable. */
const kdsSriLankaTodayKey = () =>
  new Date(Date.now() + KDS_TZ_OFFSET_MS).toISOString().slice(0, 10);

/**
 * The POS working day. Tbl_InvProfile is a single-row settings table whose
 * CurDate is advanced at day end, so the KDS/BDS board and the station
 * dashboard both follow the POS day instead of the phone calendar date.
 * ?date=YYYY-MM-DD overrides it for review and testing.
 */
const kdsBusinessDateOf = async (pool, override) => {
  const requested = String(override ?? '').trim();
  if (KDS_DATE_KEY_PATTERN.test(requested)) return requested;
  try {
    const result = await pool.request().query(`
      SELECT TOP (1) ${kdsDayKeySql('CurDate')} AS BusinessDate
      FROM dbo.Tbl_InvProfile WITH (NOLOCK)
    `);
    const value = String(result.recordset?.[0]?.BusinessDate ?? '').trim();
    if (KDS_DATE_KEY_PATTERN.test(value)) return value;
  } catch (error) {
    console.log('[KDS] business date lookup failed, using Sri Lanka today:', error?.message ?? error);
  }
  return kdsSriLankaTodayKey();
};

/** Millisecond value of a stored timestamp, with legacy zero dates removed. */
const kdsMillisOf = (value) => {
  if (value == null) return null;
  const parsed = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).getFullYear() < 2000 ? null : parsed;
};

/**
 * The menu card hides an item through a DisplayInFront flag that lives on the
 * assignment table behind Vw_MenuAssignment, not on Tbl_MenuItems. Rather than
 * hard-coding one table name, the base tables are discovered at run time: every
 * table that owns both DisplayInFront and an item-code column is updated, so
 * this keeps working if the POS renames or splits the table.
 * A no-op (not an error) when the flag lives somewhere else.
 */
const setMenuItemDisplayInFront = async (request, menuItemId, frontValue) => {
  const result = await request
    .input('MenuItmId', sql.VarChar(10), String(menuItemId ?? '').trim())
    .input('Front', sql.VarChar(1), frontValue)
    .query(`
      DECLARE @sql nvarchar(max);
      SELECT @sql = ISNULL(@sql, N'') + N'UPDATE ' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name)
        + N' SET [DisplayInFront] = @Front WHERE LTRIM(RTRIM(' + QUOTENAME(code.CodeColumn) + N')) = @MenuItmId;'
      FROM sys.tables t WITH (NOLOCK)
      INNER JOIN sys.columns c WITH (NOLOCK)
        ON c.object_id = t.object_id AND c.name = 'DisplayInFront'
      CROSS APPLY (
        SELECT TOP (1) c2.name AS CodeColumn
        FROM sys.columns c2 WITH (NOLOCK)
        WHERE c2.object_id = t.object_id
          AND c2.name IN ('MenuItemCode', 'MenuItmId', 'ItemCode')
        ORDER BY CASE c2.name WHEN 'MenuItemCode' THEN 1 WHEN 'MenuItmId' THEN 2 ELSE 3 END
      ) code;

      IF @sql IS NOT NULL
        EXEC sp_executesql @sql, N'@MenuItmId varchar(10), @Front varchar(1)', @MenuItmId = @MenuItmId, @Front = @Front;
    `);
  return result.rowsAffected?.[0] ?? 0;
};

// ─── App notification queue ─────────────────────────────────────────────────
// Kitchen/other local systems insert one row into this queue. The mobile app
// polls through the LAN backend, so phones never connect to MSSQL directly.
const ensureAppNotificationQueue = async (pool) => {
  if (!pool?.__connected) return;
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.Tbl_AppNotifications', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.Tbl_AppNotifications (
        NotificationId BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        TargetDeviceId NVARCHAR(128) NOT NULL,
        NotificationType NVARCHAR(40) NOT NULL CONSTRAINT DF_AppNotifications_Type DEFAULT N'general',
        NotificationKind NVARCHAR(50) NULL,
        StatusCode NVARCHAR(10) NULL,
        Title NVARCHAR(160) NOT NULL,
        Message NVARCHAR(500) NOT NULL,
        TableNo NVARCHAR(50) NULL,
        InvoiceNo NVARCHAR(50) NULL,
        ItemCode NVARCHAR(50) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_AppNotifications_CreatedAt DEFAULT SYSDATETIME(),
        ExpiresAt DATETIME2 NULL
      );
      CREATE INDEX IX_AppNotifications_Device_Id
        ON dbo.Tbl_AppNotifications (TargetDeviceId, NotificationId);
    END;

    IF COL_LENGTH(N'dbo.Tbl_AppNotifications', N'NotificationKind') IS NULL
      ALTER TABLE dbo.Tbl_AppNotifications ADD NotificationKind NVARCHAR(50) NULL;
    IF COL_LENGTH(N'dbo.Tbl_AppNotifications', N'StatusCode') IS NULL
      ALTER TABLE dbo.Tbl_AppNotifications ADD StatusCode NVARCHAR(10) NULL;

    IF OBJECT_ID(N'dbo.Tbl_AppNotificationItems', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.Tbl_AppNotificationItems (
        NotificationItemId BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        NotificationId BIGINT NOT NULL,
        ItemCode NVARCHAR(50) NOT NULL,
        ItemName NVARCHAR(160) NOT NULL,
        Quantity FLOAT NULL,
        ItemRemarks NVARCHAR(1500) NULL,
        ItemType NVARCHAR(10) NULL,
        CONSTRAINT FK_AppNotificationItems_Notification
          FOREIGN KEY (NotificationId) REFERENCES dbo.Tbl_AppNotifications(NotificationId)
      );
      CREATE INDEX IX_AppNotificationItems_NotificationId
        ON dbo.Tbl_AppNotificationItems (NotificationId, NotificationItemId);
    END
  `);
  console.log('[Notifications] notification header and item tables are ready');
};

void poolPromise
  .then((pool) => ensureAppNotificationQueue(pool))
  .catch((error) => console.log('[Notifications] queue setup failed', error?.message ?? error));

// Validators
const usernamePattern = /^[A-Za-z0-9]{4,8}$/;
const passwordPattern = /^[A-Za-z0-9!@#]{4,8}$/;

const validateUsername = (username) => {
  if (!username || !username.trim()) return 'Username is required.';
  if (username.length < 4) return 'Username must be at least 4 characters.';
  if (username.length > 8) return 'Username must be no more than 8 characters.';
  if (!usernamePattern.test(username)) return 'Username can only contain letters and numbers.';
  return null;
};

const validatePassword = (password) => {
  if (!password || !password.trim()) return 'Password is required.';
  if (!passwordPattern.test(password)) return 'Password must be 4–8 characters and can only contain letters, numbers, and ! @ #';
  return null;
};

// Fetch the floor (table-group) access assigned to a given user.
// Returns an array of FloorName strings — the SAME floor names used by
// Vw_Tables.GroupName and the app's floor filter (authStore.user.assignedFloors).
const getAssignedFloorsForUser = async (pool, userId) => {
  try {
    const result = await pool.request()
      .input('UserId', sql.NVarChar(50), String(userId))
      .query(`
        SELECT DISTINCT RTRIM(LTRIM(a.FloorName)) AS FloorName
        FROM dbo.Tbl_TableGroupAccess a
        WHERE RTRIM(LTRIM(CAST(a.UserId AS NVARCHAR(50)))) = RTRIM(LTRIM(@UserId))
          AND a.FloorName IS NOT NULL
          AND LTRIM(RTRIM(a.FloorName)) != ''
      `);
    return (result.recordset || [])
      .map((row) => String(row.FloorName))
      .filter(Boolean);
  } catch (err) {
    console.error('[getAssignedFloorsForUser] Error:', err);
    return [];
  }
};

// Auth: Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    // input validations
    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    const passwordErr = validatePassword(password);
    if (passwordErr) return res.status(400).json({ message: passwordErr });

    const pool = await poolPromise;


    const result = await pool.request()
      .input('username', sql.VarChar, username)
      .query('SELECT UserId, LoginName, Password, GroupId, UserName, Picture, LOCCODE FROM Tbl_UserDetails WHERE LoginName = @username');

    const user = result.recordset[0];
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });


    const passwordMatch = await bcrypt.compare(password, user.Password);
    if (!passwordMatch) return res.status(401).json({ message: 'Invalid credentials' });


    // ── Load floor access so the app can filter floors/tables to only what
    //    this user was assigned in the Manage Access screen. Without this,
    //    authStore.user.assignedFloors stays empty and the floor/table list
    //    shows nothing for the user. ──
    let assignedFloors = [];
    const isManager = ['3', '003'].includes(String(user.GroupId).trim());
    if (isManager) {
      // Managers see every floor. Use the master list (Tbl_TableGroup),
      // not Vw_Tables — otherwise floors without tables would be missing
      // from the manager's view too.
      try {
        const allFloors = await pool.request().query(
          `SELECT DISTINCT GroupName FROM Tbl_TableGroup WHERE GroupName IS NOT NULL`
        );
        assignedFloors = (allFloors.recordset || [])
          .map((row) => String(row.GroupName))
          .filter(Boolean);
      } catch (_) { /* fall back to empty below */ }
    } else {
      assignedFloors = await getAssignedFloorsForUser(pool, user.UserId);
    }

    const token = jwt.sign(
      { userId: user.UserId, username: user.LoginName, userName: user.UserName || user.LoginName, groupId: user.GroupId },
      JWT_SECRET_KEY || 'YOUR_SECRET_KEY',
      { expiresIn: '7d' }
    );

    // Convert Picture buffer to base64 string if present
    let pictureBase64 = null;
    if (user.Picture) {
      pictureBase64 = Buffer.isBuffer(user.Picture)
        ? user.Picture.toString('base64')
        : user.Picture;
    }

    return res.json({
      message: 'Login successful',
      token,
      user: {
        username: user.LoginName,
        userId: user.UserId,
        groupId: user.GroupId,
        userName: user.UserName || user.LoginName,
        picture: pictureBase64,
        locCode: user.LOCCODE,
        assignedFloors,
      },
      groupId: user.GroupId,
    });

  } catch (error) {
    console.error("[Backend Login Error]:", error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});


// ── Profile Picture: GET ──────────────────────────────────────────────────────
app.get('/api/auth/profile-picture', async (req, res) => {
  const { userId, locCode } = req.query;
  if (!userId || !locCode) return res.status(400).json({ ok: false, message: 'userId and locCode required' });
  try {
    const pool = await poolPromise;
    const result = await pool.request()
      .input('UserId', sql.Char(10), String(userId).trim())
      .input('LOCCODE', sql.Char(10), String(locCode).trim())
      .query('SELECT Picture FROM Tbl_UserDetails WHERE RTRIM(UserId) = RTRIM(@UserId) AND RTRIM(LOCCODE) = RTRIM(@LOCCODE)');
    const row = result.recordset[0];
    if (!row) return res.status(404).json({ ok: false, message: 'User not found' });
    let pictureBase64 = null;
    if (row.Picture) {
      pictureBase64 = Buffer.isBuffer(row.Picture)
        ? row.Picture.toString('base64')
        : row.Picture;
    }
    return res.json({ ok: true, picture: pictureBase64 });
  } catch (error) {
    console.error('[Profile Picture GET]', error);
    return res.status(500).json({ ok: false, message: 'Server error', error: error.message });
  }
});

// ── Profile Picture: UPDATE ───────────────────────────────────────────────────
app.post('/api/auth/update-picture', async (req, res) => {
  const { userId, locCode, picture } = req.body;
  if (!userId || !locCode || !picture) return res.status(400).json({ ok: false, message: 'userId, locCode and picture required' });
  try {
    const pool = await poolPromise;
    const picBuffer = Buffer.from(picture, 'base64');
    await pool.request()
      .input('UserId', sql.Char(10), String(userId).trim())
      .input('LOCCODE', sql.Char(10), String(locCode).trim())
      .input('Picture', sql.Image, picBuffer)
      .query('UPDATE Tbl_UserDetails SET Picture = @Picture WHERE RTRIM(UserId) = RTRIM(@UserId) AND RTRIM(LOCCODE) = RTRIM(@LOCCODE)');
    return res.json({ ok: true, message: 'Picture updated successfully' });
  } catch (error) {
    console.error('[Profile Picture UPDATE]', error);
    return res.status(500).json({ ok: false, message: 'Server error', error: error.message });
  }
});

app.get('/api/auth/check-username', async (req, res) => {
  const { username } = req.query;

  const usernameErr = validateUsername(String(username || ''));
  if (usernameErr) return res.status(400).json({ exists: false, message: usernameErr });

  try {
    const pool = await poolPromise;

    if (!pool.__connected) {
      return res.status(503).json({ exists: false, message: 'Database is not connected.' });
    }

    const result = await pool.request()
      .input('username', sql.VarChar, String(username))
      .query('SELECT 1 AS found FROM Tbl_UserDetails WHERE LoginName = @username');

    if (result.recordset.length > 0) {
      return res.json({ exists: true });
    } else {
      return res.status(404).json({ exists: false, message: 'Username not found.' });
    }
  } catch (error) {
    console.error('[check-username] DB error:', error);
    return res.status(503).json({ exists: false, message: 'Database error. Please try again.' });
  }
});

const MANAGER_ROLE_NAMES = ['manager'];

app.post('/api/auth/verify-manager', async (req, res) => {
  try {
    const { username, password } = req.body;

    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    const passwordErr = validatePassword(password);
    if (passwordErr) return res.status(400).json({ message: passwordErr });

    const pool = await poolPromise;

    const result = await pool.request()
      .input('username', sql.VarChar, username)
      .query(`
        SELECT u.UserId, u.LoginName, u.Password, u.GroupId, g.GroupDes
        FROM Tbl_UserDetails u
        LEFT JOIN Tbl_UserGroups g ON g.GroupId = u.GroupId
        WHERE u.LoginName = @username
      `);

    const user = result.recordset[0];
    if (!user) return res.status(401).json({ message: 'Invalid manager credentials' });

    const passwordMatch = await bcrypt.compare(password, user.Password);
    if (!passwordMatch) return res.status(401).json({ message: 'Invalid manager credentials' });

    const groupDes = String(user.GroupDes || '').trim().toLowerCase();
    const isManager = MANAGER_ROLE_NAMES.includes(groupDes);
    if (!isManager) {
      return res.status(403).json({ message: 'This user is not authorized to approve voids' });
    }

    return res.json({
      message: 'Manager verified',
      manager: {
        userId: user.UserId,
        username: user.LoginName,
        groupId: user.GroupId,
        role: user.GroupDes,
      },
    });
  } catch (error) {
    console.error('[Backend Verify Manager Error]:', error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Confirms the password of the user identified by the current JWT session.
// Used before leaving an in-progress Menu Card order.
app.post('/api/auth/verify-current-password', async (req, res) => {
  try {
    const password = String(req.body?.password ?? '');
    if (!password) return res.status(400).json({ ok: false, message: 'Password is required.' });

    const { userId } = getBearerUserInfo(req, '');
    if (!userId) return res.status(401).json({ ok: false, message: 'Your session has expired. Please log in again.' });

    const pool = await poolPromise;
    const result = await pool.request()
      .input('userId', sql.VarChar, userId)
      .query('SELECT Password FROM Tbl_UserDetails WHERE RTRIM(LTRIM(CAST(UserId AS NVARCHAR(50)))) = RTRIM(LTRIM(@userId))');

    const user = result.recordset?.[0];
    if (!user) return res.status(401).json({ ok: false, message: 'User session is invalid.' });

    const passwordMatch = await bcrypt.compare(password, user.Password);
    if (!passwordMatch) return res.status(401).json({ ok: false, message: 'Incorrect password. Please try again.' });

    return res.json({ ok: true });
  } catch (error) {
    console.error('[Backend Verify Current Password Error]:', error);
    return res.status(500).json({ ok: false, message: 'Unable to verify password.' });
  }
});

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { username, password, phoneNumber } = req.body;

    if (!phoneNumber) return res.status(400).json({ message: 'Phone number is required.' });

    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    const passwordErr = validatePassword(password);
    if (passwordErr) return res.status(400).json({ message: passwordErr });

    const pool = await poolPromise;
    const hashedPassword = await bcrypt.hash(password, 10);

    const transaction = new sql.Transaction(pool);
    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      const existingPhone = await new sql.Request(transaction)
        .input('phoneNumber', sql.VarChar, phoneNumber)
        .query('SELECT UserId FROM Tbl_UserDetails WHERE ContNo = @phoneNumber');

      if (existingPhone.recordset.length > 0) {
        await new sql.Request(transaction)
          .input('phoneNumber', sql.VarChar, phoneNumber)
          .input('username', sql.VarChar, username)
          .input('password', sql.VarChar, hashedPassword)
          .query(`
            UPDATE Tbl_UserDetails
            SET LoginName = @username, Password = @password
            WHERE ContNo = @phoneNumber
          `);

        await transaction.commit();
        return res.json({ message: 'Account credentials updated successfully!' });
      }

      const existingUser = await new sql.Request(transaction)
        .input('username', sql.VarChar, username)
        .query('SELECT LoginName FROM Tbl_UserDetails WHERE LoginName = @username');

      if (existingUser.recordset.length > 0) {
        await transaction.rollback();
        return res.status(409).json({ message: 'Username already exists.' });
      }

      const maxIdResult = await new sql.Request(transaction)
        .query(`
          SELECT ISNULL(MAX(CAST(SUBSTRING(UserId, 2, LEN(UserId)) AS INT)), 0) + 1 AS NextId
          FROM Tbl_UserDetails
          WHERE UserId LIKE 'U[0-9]%'
            AND ISNUMERIC(SUBSTRING(UserId, 2, LEN(UserId))) = 1
        `);
      const nextId = 'U' + String(maxIdResult.recordset[0].NextId).padStart(3, '0');

      await new sql.Request(transaction)
        .input('userId',      sql.Char(10),    nextId)
        .input('username',    sql.VarChar(400), username)
        .input('password',    sql.VarChar(255), hashedPassword)
        .input('phoneNumber', sql.VarChar(100), phoneNumber)
        .query(`
          INSERT INTO Tbl_UserDetails (
            UserId, NIC, LogName, PSW,
            LoginName, Password,
            GroupId, UserName, Rmks,
            Add1, Add2, Add3, Add4,
            ContNo, Email,
            DOB, DOJ, DOL,
            CreateUser, Enable, LOCCODE
          ) VALUES (
            @userId, '', '', '',
            @username, @password,
            '0', @username, '',
            '', '', '', '',
            @phoneNumber, '',
            GETDATE(), GETDATE(), GETDATE(),
            '0', 1, '01'
          )
        `);

      await transaction.commit();
      return res.json({ message: 'Account created successfully' });

    } catch (txError) {
      try { await transaction.rollback(); } catch (_) {}
      throw txError;
    }
  } catch (error) {
    console.error("[Backend Error] Signup process failed:", error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const { username } = req.body;

    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    const pool = await poolPromise;

    const result = await pool.request()
      .input('username', sql.VarChar, username)
      .query('SELECT LoginName, ContNo FROM Tbl_UserDetails WHERE LoginName = @username');

    const user = result.recordset[0];
    if (!user) return res.status(404).json({ message: 'User not found.' });

    return res.json({
      message: 'Verification code sent',
      phoneNumber: user.ContNo
    });
  } catch (error) {
    console.error("[Backend Forgot Password Error]:", error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});


app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { username, newPassword } = req.body;

    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    const passwordErr = validatePassword(newPassword);
    if (passwordErr) return res.status(400).json({ message: passwordErr });

    const pool = await poolPromise;
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const result = await pool.request()
      .input('username', sql.VarChar, username)
      .input('password', sql.VarChar, hashedPassword)
      .query('UPDATE Tbl_UserDetails SET Password = @password WHERE LoginName = @username');

    if (result.rowsAffected[0] === 0) return res.status(404).json({ message: 'User not found.' });

    return res.json({ message: 'Password reset successful' });
  } catch (error) {
    console.error("[Backend Reset Password Error]:", error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});


app.post('/api/auth/change-password', async (req, res) => {
  try {
    const { username, currentPassword, newPassword } = req.body;

    const usernameErr = validateUsername(username);
    if (usernameErr) return res.status(400).json({ message: usernameErr });

    if (!currentPassword) return res.status(400).json({ message: 'Current password is required.' });

    const passwordErr = validatePassword(newPassword);
    if (passwordErr) return res.status(400).json({ message: passwordErr });

    const pool = await poolPromise;

    const result = await pool.request()
      .input('username', sql.VarChar, username)
      .query('SELECT LoginName, Password FROM Tbl_UserDetails WHERE LoginName = @username');

    const user = result.recordset[0];
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const passwordMatch = await bcrypt.compare(currentPassword, user.Password);
    if (!passwordMatch) return res.status(401).json({ message: 'Current password is incorrect.' });

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const updateResult = await pool.request()
      .input('username', sql.VarChar, username)
      .input('password', sql.VarChar, hashedPassword)
      .query('UPDATE Tbl_UserDetails SET Password = @password WHERE LoginName = @username');

    if (updateResult.rowsAffected[0] === 0) {
      return res.status(500).json({ message: 'Failed to update password.' });
    }

    return res.json({ message: 'Password changed successfully' });
  } catch (error) {
    console.error("[Backend Change Password Error]:", error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Table routes
app.get('/api/floors', async (req, res) => {
  try {
    const pool = await poolPromise;
    // Use Tbl_TableGroup (the master floor list), NOT Vw_Tables.
    // Vw_Tables only contains floors that currently have tables, so any
    // assigned floor without tables (e.g. "C. SECOND FLOOR", "E. ROOM
    // SERVICE", "F. EATS") was being dropped here — which made assigned
    // floors disappear from the app's floor/table selection.
    const result = await pool.request()
      .query(`
        SELECT GroupId, GroupName
        FROM Tbl_TableGroup
        WHERE GroupName IS NOT NULL AND LTRIM(RTRIM(GroupName)) != ''
        ORDER BY GroupName
      `);

    return res.json({ floors: result.recordset });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/tables', async (req, res) => {
  try {
    const { floor } = req.query;

    if (!floor) return res.status(400).json({ message: 'Floor is required.' });

    const pool = await poolPromise;
    const result = await pool.request()
      .input('floor', sql.VarChar, floor)
      .query(`
        SELECT TableNo, GroupName, Vaccant, ResID, ListingOrder
FROM Vw_Tables
WHERE Enable = 1
  AND GroupName = @floor
ORDER BY ListingOrder
      `);

    return res.json({ tables: result.recordset });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/tables/counts', async (req, res) => {
  try {
    const { floor } = req.query;

    const pool = await poolPromise;
    let request = pool.request();
    let floorClause = '';
    if (floor) {
      request = request.input('floor', sql.VarChar, floor);
      floorClause = ' AND GroupName = @floor';
    }

    const query = `
      SELECT
        (SELECT COUNT(TableNo) FROM Vw_Tables WHERE Vaccant = 'Y' AND Enable = '1' AND (ResID IS NULL OR LTRIM(RTRIM(ResID)) = '') ${floorClause}) AS VaccantCount,
        (SELECT COUNT(TableNo) FROM Vw_Tables WHERE Vaccant = 'N' AND Enable = '1' ${floorClause}) AS OccupiedCount,
        (SELECT COUNT(TableNo) FROM Vw_Tables WHERE Enable = '1' AND ResID IS NOT NULL AND LTRIM(RTRIM(ResID)) <> '' ${floorClause}) AS ReservedCount
    `;

    const result = await request.query(query);

    return res.json(result.recordset[0]);
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/void-remarks', async (_req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT VoidRmkId, VoidDescription
      FROM dbo.Tbl_VoidRemarks
      WHERE Enable = 'True'
    `);

    return res.json(Array.isArray(result.recordset) ? result.recordset : []);
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Menu/Category routes
app.get('/api/menu/categories', async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request()
      .query(`
        SELECT DISTINCT
          Level1 AS Level,
          L1Des AS LDes,
          'C' AS Type,
          '0' AS SalesPrice,
          L1LitingOrder
        FROM Vw_MenuAssignment
        WHERE DisplayInFront = '1'
          AND MenuAssiEnable = '1'
          AND MenuItemEnable = '1'
        ORDER BY L1LitingOrder
      `);

    const formattedCategories = result.recordset.map(row => ({
      id: row.Level,
      label: row.LDes,
      type: row.Type,
      price: parseFloat(row.SalesPrice),
      listingOrder: row.L1LitingOrder,
      color: '#E3F2FD'
    }));

    return res.json({ categories: formattedCategories });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/menu/main-categories', async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT DISTINCT
          m.Category AS CategoryCode,
          CASE m.Category
              WHEN 'F' THEN 'Foods'
              WHEN 'B' THEN 'Bleverages'
              WHEN 'S' THEN 'Siga'
              WHEN 'O' THEN 'Others'
              ELSE m.Category
          END AS CategoryName
      FROM Vw_MenuAssignment m
      WHERE m.DisplayInFront = '1'
        AND m.MenuAssiEnable = '1'
        AND m.MenuItemEnable = '1'
        AND EXISTS (
          SELECT 1
          FROM Vw_MenuAssignment c
          WHERE c.DisplayInFront = '1'
            AND c.MenuAssiEnable = '1'
            AND c.MenuItemEnable = '1'
            AND c.Category = m.Category
            AND NULLIF(LTRIM(RTRIM(ISNULL(c.L1Des, ''))), '') IS NOT NULL
        )
      ORDER BY
          CASE m.Category
              WHEN 'F' THEN 1
              WHEN 'B' THEN 2
              WHEN 'S' THEN 3
              WHEN 'O' THEN 4
              ELSE 5
          END
    `);

    return res.json({ tabs: result.recordset });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/menu/sub-categories', async (req, res) => {
  try {
    const { category } = req.query;

    if (!category) {
      return res.status(400).json({ message: 'category is required.' });
    }

    const pool = await poolPromise;
    const result = await pool.request()
      .input('category', sql.VarChar, String(category).trim())
      .query(`
        SELECT DISTINCT
            Level1 AS Level,
            L1Des AS LDes,
            'C' AS Type,
            '0' AS SalesPrice,
            L1LitingOrder
        FROM Vw_MenuAssignment
        WHERE DisplayInFront = '1'
          AND MenuAssiEnable = '1'
          AND MenuItemEnable = '1'
          AND Category = @category
        ORDER BY L1LitingOrder
      `);

    return res.json({ subCategories: result.recordset });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/api/remarks/order-descriptions', async (_req, res) => {
  let remarkPool;
  try {
    const rmksDbConfig = {
      user: sysConfig.REMARKS_DB_USER || sysConfig.DB_USER,
      password: sysConfig.REMARKS_DB_PASS || sysConfig.DB_PASS,
      server: sysConfig.REMARKS_DB_SERVER || sysConfig.DB_SERVER,
      database: sysConfig.REMARKS_DB_NAME || sysConfig.DB_NAME,
      options: {
        encrypt: false,
        trustServerCertificate: true,
        enableArithAbort: true,
      },
      pool: {
        max: 10,
        min: 0,
        idleTimeoutMillis: 30000,
      },
    };

    remarkPool = await new sql.ConnectionPool(rmksDbConfig).connect();

    const result = await remarkPool.request().query(`
      SELECT DESCRIPTIONS
      FROM dbo.Tbl_OrderDescriptions
      WHERE Enable = 'True'
      ORDER BY DESCRIPTIONS ASC
    `);

    const descriptions = Array.isArray(result.recordset)
      ? result.recordset
          .map((row) => String(row.DESCRIPTIONS ?? '').trim())
          .filter(Boolean)
      : [];

    return res.json({ ok: true, descriptions });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: 'Failed to load order descriptions.',
      error: error.message,
    });
  } finally {
    if (remarkPool) {
      try {
        await remarkPool.close();
      } catch (_) {}
    }
  }
});

const buildMenuLevelQuery = (intLevel) => {
  if (intLevel === 1) {
    return `
        Select distinct(Level2) As Level, L2Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 AND Level2 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type,SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 AND Level2 =''
    `;
  }
  if (intLevel === 2) {
    return `
        Select distinct(Level3) As Level, L3Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 AND Level3 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type,SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 AND Level3 =''
    `;
  }
  if (intLevel === 3) {
    return `
        Select distinct(Level4) As Level, L4Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 AND Level4 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type,SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 AND Level4 =''
    `;
  }
  if (intLevel === 4) {
    return `
        Select distinct(Level5) As Level, L5Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 AND Level5 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type,SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 AND Level5 =''
    `;
  }
  if (intLevel === 5) {
    return `
        Select distinct(Level6) As Level, L6Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 And Level5= @level5 AND Level6 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type, SalesPrice  from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 And Level5= @level5 AND Level6 =''
    `;
  }
  if (intLevel === 6) {
    return `
        Select distinct(Level7) As Level, L7Des as LDes,'C' As Type,'0' As SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 And Level5= @level5 And Level6= @level6 AND Level7 <>''
        UNION
        Select MenuItemCode,MenuItmDes,'I' As Type, SalesPrice  from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And Level3= @level3 And Level4= @level4 And Level5= @level5 And Level6= @level6 AND Level7 =''
    `;
  }
  if (intLevel === 7) {
    return `
        Select MenuItemCode As Level ,MenuItmDes as LDes,'I' As Type,SalesPrice from Vw_MenuAssignment  Where DisplayInFront = '1' And MenuAssiEnable='1' And MenuItemEnable = '1'
        And  Level1= @level1 And  Level2= @level2 And  Level3= @level3 And  Level4= @level4 And  Level5= @level5 And  Level6= @level6 And  Level7= @level7  order by LISTINGORDER
    `;
  }
  return '';
};

app.get('/api/menu/level', async (req, res) => {
  try {
    const intLevel = Number(req.query.intLevel);
    const queryText = buildMenuLevelQuery(intLevel);

    if (!queryText) {
      return res.status(400).json({ message: 'intLevel must be between 1 and 7.' });
    }

    const pool = await poolPromise;
    const request = pool.request();

    ['level1', 'level2', 'level3', 'level4', 'level5', 'level6', 'level7'].forEach((key) => {
      if (req.query[key] !== undefined) {
        request.input(key, sql.VarChar, String(req.query[key]).trim());
      }
    });

    const result = await request.query(queryText);

    return res.json({ rows: result.recordset });
  } catch (error) {
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// ── ItemPic conversion helpers ────────────────────────────────────────────────

/**
 * Extracts the largest image frame from a Windows ICO binary buffer.
 * Returns { buf, mime } where mime is 'image/png' or 'image/jpeg',
 * or null if the frame cannot be extracted or is a raw BMP/DIB.
 */
const extractIcoFrame = (icoBuf) => {
  try {
    if (icoBuf.length < 6) return null;
    const isIco = icoBuf[0] === 0x00 && icoBuf[1] === 0x00 &&
                  icoBuf[2] === 0x01 && icoBuf[3] === 0x00;
    if (!isIco) return null;

    const imageCount = icoBuf.readUInt16LE(4);
    let bestBuf = null, bestMime = null, bestSize = 0;

    for (let i = 0; i < imageCount; i++) {
      const entry = 6 + i * 16;
      if (entry + 16 > icoBuf.length) break;
      const w      = icoBuf[entry]     || 256;
      const h      = icoBuf[entry + 1] || 256;
      const size   = w * h;
      const len    = icoBuf.readUInt32LE(entry + 8);
      const offset = icoBuf.readUInt32LE(entry + 12);
      if (offset + len > icoBuf.length || len < 4) continue;

      const frame = icoBuf.slice(offset, offset + len);
      const isPng  = frame[0] === 0x89 && frame[1] === 0x50 && frame[2] === 0x4e && frame[3] === 0x47;
      const isJpeg = frame[0] === 0xff && frame[1] === 0xd8;

      if ((isPng || isJpeg) && size > bestSize) {
        bestBuf  = frame;
        bestMime = isPng ? 'image/png' : 'image/jpeg';
        bestSize = size;
      }
    }
    return bestBuf ? { buf: bestBuf, mime: bestMime } : null;
  } catch { return null; }
};

/**
 * Converts a Windows BMP/DIB buffer (with or without file header) to a
 * minimal valid PNG using pure Node.js — no external libraries needed.
 * Supports 32-bit BGRA and 24-bit BGR DIBs (the two formats found in ICO).
 */
const encodePng = (rgba, width, height) => {
  const zlib = require('zlib');
  const crc32 = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c;
    }
    return (buf, off = 0, len = buf.length) => {
      let c = 0xffffffff;
      for (let i = off; i < off + len; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
  })();
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf  = Buffer.alloc(4); lenBuf.writeUInt32BE(data.length);
    const combined = Buffer.concat([typeBuf, data]);
    const crcBuf  = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(combined));
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = ihdr[11] = ihdr[12] = 0;
  const filtered = Buffer.alloc(height * (1 + width * 4));
  for (let row = 0; row < height; row++) {
    filtered[row * (1 + width * 4)] = 0;
    rgba.copy(filtered, row * (1 + width * 4) + 1, row * width * 4, (row + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(filtered, { level: 6 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
};

const dibToPngBase64 = (dibBuf) => {
  try {
    let pixelOffset, infoOffset;
    if (dibBuf[0] === 0x42 && dibBuf[1] === 0x4d) {
      pixelOffset = dibBuf.readUInt32LE(10);
      infoOffset  = 14;
    } else {
      infoOffset  = 0;
      const infoSize = dibBuf.readUInt32LE(0);
      pixelOffset    = infoSize;
    }

    const width    = dibBuf.readInt32LE(infoOffset + 4);
    const height   = dibBuf.readInt32LE(infoOffset + 8);
    const bitCount = dibBuf.readUInt16LE(infoOffset + 14);
    const absHeight = Math.abs(height);
    const topDown   = height < 0;
    // ICO DIBs double the height to include AND mask — real image = top half
    const imgHeight = Math.ceil(absHeight / 2) || absHeight;

    if (width <= 0 || absHeight <= 0) return null;

    // 4-bit paletted
    if (bitCount === 4) {
      const colorTableOffset = infoOffset + 40;
      const palette = [];
      for (let c = 0; c < 16; c++) {
        const o = colorTableOffset + c * 4;
        palette.push([dibBuf[o+2]||0, dibBuf[o+1]||0, dibBuf[o]||0, 255]);
      }
      const rowStride = Math.ceil(width / 2 / 4) * 4;
      const pixData   = colorTableOffset + 64;
      const rgba = Buffer.alloc(width * imgHeight * 4, 0);
      for (let row = 0; row < imgHeight; row++) {
        const srcRow  = topDown ? row : (imgHeight - 1 - row);
        const srcBase = pixData + srcRow * rowStride;
        const dstBase = row * width * 4;
        for (let col = 0; col < width; col++) {
          const byteVal = dibBuf[srcBase + Math.floor(col / 2)] || 0;
          const nibble  = (col % 2 === 0) ? (byteVal >> 4) & 0xf : byteVal & 0xf;
          const [r, g, b, a] = palette[nibble] || [0, 0, 0, 255];
          rgba[dstBase + col*4] = r; rgba[dstBase + col*4+1] = g;
          rgba[dstBase + col*4+2] = b; rgba[dstBase + col*4+3] = a;
        }
      }
      return encodePng(rgba, width, imgHeight);
    }

    // 8-bit paletted
    if (bitCount === 8) {
      const colorTableOffset = infoOffset + 40;
      const palette = [];
      for (let c = 0; c < 256; c++) {
        const o = colorTableOffset + c * 4;
        palette.push([dibBuf[o+2]||0, dibBuf[o+1]||0, dibBuf[o]||0, 255]);
      }
      const rowStride = Math.ceil(width / 4) * 4;
      const pixData   = colorTableOffset + 1024;
      const rgba = Buffer.alloc(width * imgHeight * 4, 0);
      for (let row = 0; row < imgHeight; row++) {
        const srcRow  = topDown ? row : (imgHeight - 1 - row);
        const srcBase = pixData + srcRow * rowStride;
        const dstBase = row * width * 4;
        for (let col = 0; col < width; col++) {
          const idx = dibBuf[srcBase + col] || 0;
          const [r, g, b, a] = palette[idx] || [0, 0, 0, 255];
          rgba[dstBase + col*4] = r; rgba[dstBase + col*4+1] = g;
          rgba[dstBase + col*4+2] = b; rgba[dstBase + col*4+3] = a;
        }
      }
      return encodePng(rgba, width, imgHeight);
    }

    // 24-bit or 32-bit
    if (bitCount !== 24 && bitCount !== 32) {
      console.log('[ItemPic] Unsupported bitCount', bitCount, 'for DIB', width, 'x', absHeight);
      return null;
    }
    const bytesPerPixel = bitCount / 8;
    const rowStride = Math.ceil(width * bytesPerPixel / 4) * 4;
    const rgba = Buffer.alloc(width * imgHeight * 4);
    for (let row = 0; row < imgHeight; row++) {
      const srcRow  = topDown ? row : (imgHeight - 1 - row);
      const srcBase = pixelOffset + srcRow * rowStride;
      const dstBase = row * width * 4;
      for (let col = 0; col < width; col++) {
        const src = srcBase + col * bytesPerPixel;
        const dst = dstBase + col * 4;
        rgba[dst] = dibBuf[src+2]; rgba[dst+1] = dibBuf[src+1];
        rgba[dst+2] = dibBuf[src]; rgba[dst+3] = bitCount === 32 ? dibBuf[src+3] : 255;
      }
    }
    return encodePng(rgba, width, imgHeight);
  } catch (e) {
    console.log('[ItemPic] dibToPngBase64 error:', e.message);
    return null;
  }
};

/**
 * Converts an ItemPic Buffer (ICO format from DB) to a data URI
 * that React Native can render. Returns null if conversion fails.
 */
const itemPicToDataUri = (raw) => {
  try {
    if (!raw) return null;
    let buf;
    if (Buffer.isBuffer(raw)) {
      buf = raw;
    } else if (typeof raw === 'string') {
      // Could be hex string or base64 data URI already
      if (raw.startsWith('data:')) return raw;
      buf = Buffer.from(raw, 'hex');
    } else {
      buf = Buffer.from(String(raw), 'hex');
    }
    if (buf.length < 4) return null;

    // Check for ICO magic bytes (00 00 01 00)
    const isIco = buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00;

    if (isIco) {
      // Try to get a PNG or JPEG frame directly
      const frame = extractIcoFrame(buf);
      if (frame) return `data:${frame.mime};base64,${frame.buf.toString('base64')}`;

      // Frames are raw DIB — convert the largest one to PNG
      const imageCount = buf.readUInt16LE(4);
      let bestDib = null, bestSize = 0;
      for (let i = 0; i < imageCount; i++) {
        const entry  = 6 + i * 16;
        if (entry + 16 > buf.length) break;
        const w      = buf[entry]     || 256;
        const h      = buf[entry + 1] || 256;
        const size   = w * h;
        const len    = buf.readUInt32LE(entry + 8);
        const offset = buf.readUInt32LE(entry + 12);
        if (offset >= buf.length) continue;
        // Clamp len to available bytes — some small ICOs have slightly wrong len
        const availLen = Math.min(len, buf.length - offset);
        if (availLen < 4) continue;
        if (size > bestSize) { bestSize = size; bestDib = buf.slice(offset, offset + availLen); }
      }
      if (bestDib) return dibToPngBase64(bestDib);
      return null;
    }

    // Not ICO — try PNG / JPEG directly
    if (buf[0] === 0x89 && buf[1] === 0x50) return `data:image/png;base64,${buf.toString('base64')}`;
    if (buf[0] === 0xff && buf[1] === 0xd8) return `data:image/jpeg;base64,${buf.toString('base64')}`;
    return null;
  } catch (e) {
    console.log('[ItemPic] itemPicToDataUri error:', e.message);
    return null;
  }
};

// ─────────────────────────────────────────────────────────────────────────────

// Combo candidates need not be visible as standalone front-menu items.
app.get('/api/menu/combo-items', async (_req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT DISTINCT a.MenuItemCode, a.MenuItmDes, a.SalesPrice,
        CAST(1 AS bit) AS ComboItems, CAST(1 AS bit) AS ItemAvailable
      FROM dbo.Tbl_MenuItems m WITH (NOLOCK)
      INNER JOIN dbo.Vw_MenuAssignment a WITH (NOLOCK) ON a.MenuItemCode = m.MenuItmId
      WHERE m.ComboItem = 1 AND ISNULL(m.AskForPrice, 0) = 0 AND ISNULL(m.ItemNotAvailable, 0) = 0
        AND a.MenuAssiEnable = '1' AND a.MenuItemEnable = '1'
      ORDER BY a.MenuItmDes
    `);
    return res.json({ items: result.recordset ?? [] });
  } catch (error) {
    console.error('[ComboItems]', error);
    return res.status(500).json({ message: 'Unable to load combo items' });
  }
});

app.get('/api/menu/items', async (req, res) => {
  try {
    // ItemPicMob values are BLOBs. Query the small menu page first and fetch
    // only that page's mobile pictures separately; joining a BLOB to the large
    // view can exhaust SQL Server's internal memory pool even with pagination.
    const requestedLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.floor(requestedLimit))) : 50;
    const after = typeof req.query.after === 'string' ? req.query.after.trim() : '';
    console.log(`[Backend] GET /api/menu/items page after=${after || '(start)'} limit=${limit}`);

    const pool = await poolPromise;
    const pageRequest = pool.request();
    pageRequest.input('after', sql.VarChar(100), after);
    pageRequest.input('limit', sql.Int, limit);
    const pageResult = await pageRequest.query(`
      SELECT TOP (@limit)
        a.MenuItemCode,
        a.MenuItmDes,
        a.SalesPrice,
        a.Category,
        a.Level1, a.Level2, a.Level3, a.Level4, a.Level5, a.Level6, a.Level7,
        a.L1Des, a.L2Des, a.L3Des, a.L4Des, a.L5Des, a.L6Des, a.L7Des,
        a.L1LitingOrder,
        a.DisplayInFront,
        a.MenuAssiEnable,
        a.MenuItemEnable,
        a.LISTINGORDER,
        m.DisplayItemDes,
        m.AskForPrice,
        m.SetMenu,
        m.ComboItem AS ComboItems,
        CAST(CASE WHEN ISNULL(m.ItemNotAvailable, 0) = 1 THEN 0 ELSE 1 END AS bit) AS ItemAvailable,
        m.ItemNotAvailable
      FROM Vw_MenuAssignment a WITH (NOLOCK)
      INNER JOIN dbo.Tbl_MenuItems m WITH (NOLOCK)
        ON m.MenuItmId = a.MenuItemCode
      WHERE a.DisplayInFront = '1'
        AND a.MenuAssiEnable = '1'
        AND a.MenuItemEnable = '1'
        AND ISNULL(m.ItemNotAvailable, 0) = 0
        AND a.MenuItemCode > @after
      ORDER BY a.MenuItemCode
    `);
    const rows = pageResult?.recordset ?? [];

    // This query reads at most `limit` images. It deliberately does not join
    // Tbl_MenuItems to Vw_MenuAssignment, preventing a huge BLOB hash/sort.
    const codes = [...new Set(rows.map((row) => String(row.MenuItemCode ?? '').trim()).filter(Boolean))];
    const pictureByCode = new Map();
    if (codes.length) {
      const pictureRequest = pool.request();
      const parameters = codes.map((code, index) => {
        const name = `code${index}`;
        pictureRequest.input(name, sql.VarChar(100), code);
        return `@${name}`;
      });
      const pictureResult = await pictureRequest.query(`
        SELECT MenuItmId, ItemPicMob
        FROM dbo.Tbl_MenuItems WITH (NOLOCK)
        WHERE MenuItmId IN (${parameters.join(', ')})
      `);
      for (const picture of pictureResult?.recordset ?? []) {
        pictureByCode.set(String(picture.MenuItmId ?? '').trim(), picture.ItemPicMob);
      }
    }

    const seen = new Map();
    const processedRows = rows.map((row) => {
      const rawPicture = pictureByCode.get(String(row.MenuItemCode ?? '').trim());
      if (!rawPicture) return { ...row, ItemPicMob: null };
      try {
        const buf = rawPicture;
        const mid = Math.floor(buf.length / 2);
        const key = `${buf.length}_${buf.toString('hex', 0, 8)}_${buf.toString('hex', mid, mid + 8)}_${buf.toString('hex', Math.max(0, buf.length - 8))}`;
        if (!seen.has(key)) seen.set(key, itemPicToDataUri(buf));
        return { ...row, ItemPicMob: seen.get(key) };
      } catch (error) {
        console.log('[ItemPic] EXCEPTION', row.MenuItemCode, error.message);
        return { ...row, ItemPicMob: null };
      }
    });

    const nextCursor = processedRows.length
      ? String(processedRows[processedRows.length - 1].MenuItemCode ?? '').trim()
      : null;
    console.log(`[Backend] /api/menu/items page rows=${processedRows.length}`);
    return res.json({
      items: processedRows,
      limit,
      hasMore: processedRows.length === limit && Boolean(nextCursor),
      nextCursor,
      lastSyncTime: new Date().toISOString(),
      ok: true,
    });
  } catch (error) {
    console.log('[Backend] /api/menu/items error', error && error.message ? error.message : error);
    return res.status(500).json({
      ok: false,
      error: error && error.message ? error.message : String(error),
    });
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// Kitchen Display System: menu availability
// Vw_MenuItems is the source for the KDS selector. The physical field is
// Tbl_MenuItems.ItemNotAvailable: 0 = available/default, 1 = unavailable.
// The API preserves the client-facing ItemAvailable value (1 = available).
app.get('/api/kds/menu-items', async (req, res) => {
  try {
    const search = String(req.query.search ?? '').trim();
    // The Unavailable screen works on the WHOLE catalogue in one go: a filter or
    // a page boundary here would leave items out of their category silently.
    const requestedLimit = Number(req.query.limit ?? 2000);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(5000, Math.max(1, Math.floor(requestedLimit)))
      : 2000;

    const pool = await poolPromise;
    const result = await pool.request()
      .input('Search', sql.VarChar(100), search)
      .input('Limit', sql.Int, limit)
      .query(`
        -- Vw_MenuItems can contain more than one assignment row for the same
        -- menu item. KDS availability is maintained by MenuItmId, so return
        -- one stable row per item rather than duplicate checkbox rows.
        --
        -- Category is the single-letter main group used by the menu card tabs
        -- (F = Foods, B = Beverages, S = Siga, O = Others). The sub-category is
        -- Level1 / L1Des from Vw_MenuAssignment, the same pair the menu card
        -- lists under each main tab; OUTER APPLY keeps it to one row per item
        -- and never drops an item that has no assignment row.
        WITH ItemRows AS (
          SELECT
            LTRIM(RTRIM(v.MenuItmId)) AS MenuItmId,
            LTRIM(RTRIM(v.MenuItmDes)) AS MenuItmDes,
            LTRIM(RTRIM(v.Category)) AS Category,
            v.SalesPrice AS SalesPrice,
            CASE WHEN ISNULL(m.ItemNotAvailable, 0) = 1 THEN 0 ELSE 1 END AS ItemAvailable,
            ISNULL(sub.SubCategory, '') AS SubCategory,
            ISNULL(sub.SubCategoryOrder, 0) AS SubCategoryOrder
          FROM dbo.Vw_MenuItems v WITH (NOLOCK)
          INNER JOIN dbo.Tbl_MenuItems m WITH (NOLOCK)
            ON LTRIM(RTRIM(m.MenuItmId)) = LTRIM(RTRIM(v.MenuItmId))
          OUTER APPLY (
            -- The sub category is where the item BELONGS, not whether the menu
            -- card currently shows it. Making an item unavailable clears
            -- DisplayInFront (that is what hides it from the card), so requiring
            -- DisplayInFront = '1' here used to drop the item into "Other items"
            -- the moment it was switched off. DisplayInFront is therefore only a
            -- preference in the ORDER BY, never a filter — a hidden item keeps
            -- its real sub category.
            SELECT TOP (1)
              LTRIM(RTRIM(a.L1Des)) AS SubCategory,
              ISNULL(a.L1LitingOrder, 0) AS SubCategoryOrder
            FROM dbo.Vw_MenuAssignment a WITH (NOLOCK)
            WHERE LTRIM(RTRIM(a.MenuItemCode)) = LTRIM(RTRIM(v.MenuItmId))
              AND NULLIF(LTRIM(RTRIM(ISNULL(a.L1Des, ''))), '') IS NOT NULL
            ORDER BY CASE WHEN ISNULL(LTRIM(RTRIM(a.DisplayInFront)), '') = '1' THEN 0 ELSE 1 END,
                     ISNULL(a.L1LitingOrder, 0),
                     LTRIM(RTRIM(a.Level1))
          ) sub
          WHERE @Search = ''
             OR LTRIM(RTRIM(v.MenuItmId)) LIKE '%' + @Search + '%'
             OR v.MenuItmDes LIKE '%' + @Search + '%'
        ),
        UniqueMenuItems AS (
          SELECT
            MenuItmId,
            MAX(MenuItmDes) AS MenuItmDes,
            MAX(Category) AS Category,
            MAX(SalesPrice) AS SalesPrice,
            CAST(MIN(ItemAvailable) AS bit) AS ItemAvailable,
            MAX(SubCategory) AS SubCategory,
            MAX(SubCategoryOrder) AS SubCategoryOrder
          FROM ItemRows
          GROUP BY MenuItmId
        )
        SELECT TOP (@Limit)
          MenuItmId, MenuItmDes, Category, SalesPrice, ItemAvailable,
          SubCategory, SubCategoryOrder
        FROM UniqueMenuItems
        ORDER BY MenuItmDes ASC, MenuItmId ASC
      `);

    return res.json({ ok: true, items: result.recordset ?? [] });
  } catch (error) {
    console.log('[KDS] menu availability list error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// Current availability state for the Item notification tab. This is separate
// from the notification history: it always returns every item currently at 0.
app.get('/api/kds/unavailable-items', async (_req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      -- Keep the permanent unavailable list one row per MenuItmId. The view
      -- can include multiple menu-assignment rows for a single item. The
      -- physical availability flag belongs to Tbl_MenuItems, not the view.
      SELECT
        LTRIM(RTRIM(v.MenuItmId)) AS MenuItmId,
        MAX(LTRIM(RTRIM(v.MenuItmDes))) AS MenuItmDes
      FROM dbo.Vw_MenuItems v WITH (NOLOCK)
      INNER JOIN dbo.Tbl_MenuItems m WITH (NOLOCK)
        ON LTRIM(RTRIM(m.MenuItmId)) = LTRIM(RTRIM(v.MenuItmId))
      WHERE ISNULL(m.ItemNotAvailable, 0) = 1
      GROUP BY LTRIM(RTRIM(v.MenuItmId))
      ORDER BY MAX(LTRIM(RTRIM(v.MenuItmDes))) ASC, LTRIM(RTRIM(v.MenuItmId)) ASC
    `);
    return res.json({ ok: true, items: result.recordset ?? [] });
  } catch (error) {
    console.log('[KDS] unavailable item list error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});


app.patch('/api/kds/menu-items/:menuItemId/availability', async (req, res) => {
  try {
    const menuItemId = String(req.params.menuItemId ?? '').trim();
    const rawAvailability = req.body?.itemAvailable;
    const itemAvailable = rawAvailability === true || rawAvailability === 1 || rawAvailability === '1';
    const suppliedValueIsValid = rawAvailability === true || rawAvailability === false
      || rawAvailability === 1 || rawAvailability === 0 || rawAvailability === '1' || rawAvailability === '0';
    const editedBy = String(req.body?.editedBy ?? 'KDS').trim().slice(0, 10) || 'KDS';

    if (!menuItemId || !suppliedValueIsValid) {
      return res.status(400).json({ ok: false, message: 'A menu item ID and itemAvailable (true or false) are required.' });
    }

    const pool = await poolPromise;
    const result = await pool.request()
      .input('MenuItmId', sql.VarChar(10), menuItemId)
      .input('ItemNotAvailable', sql.Bit, itemAvailable ? 0 : 1)
      .input('EditedBy', sql.VarChar(10), editedBy)
      .query(`
        UPDATE dbo.Tbl_MenuItems
        SET ItemNotAvailable = @ItemNotAvailable,
            LastEditDate = GETDATE(),
            EditedBy = @EditedBy
        OUTPUT
          LTRIM(RTRIM(INSERTED.MenuItmId)) AS MenuItmId,
          LTRIM(RTRIM(INSERTED.MenuItmDes)) AS MenuItmDes,
          CAST(CASE WHEN ISNULL(INSERTED.ItemNotAvailable, 0) = 1 THEN 0 ELSE 1 END AS bit) AS ItemAvailable
        WHERE LTRIM(RTRIM(MenuItmId)) = @MenuItmId
      `);

    const item = result.recordset?.[0];
    if (!item) {
      return res.status(404).json({ ok: false, message: 'Menu item was not found.' });
    }

    // Keep the menu card in step with the order screens: an unavailable item is
    // hidden from the card by clearing DisplayInFront, and restored with it.
    try {
      await setMenuItemDisplayInFront(pool.request(), menuItemId, itemAvailable ? '1' : '0');
    } catch (displayError) {
      console.log('[KDS] DisplayInFront update failed for', menuItemId, displayError?.message ?? displayError);
    }

    return res.json({ ok: true, item });
  } catch (error) {
    console.log('[KDS] update menu availability error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});


// Save a KDS availability batch in one transaction. Notification delivery is
// deliberately delayed until this explicit Save action: one IT broadcast
// contains every item that changed from ItemNotAvailable = 0 to 1.
app.post('/api/kds/menu-items/availability/batch', async (req, res) => {
  const rawUpdates = Array.isArray(req.body?.updates) ? req.body.updates : [];
  const editedBy = String(req.body?.editedBy ?? 'KDS').trim().slice(0, 10) || 'KDS';
  const changes = new Map();

  for (const raw of rawUpdates) {
    const menuItemId = String(raw?.menuItemId ?? raw?.MenuItmId ?? '').trim();
    const rawAvailable = raw?.itemAvailable;
    const isValid = rawAvailable === true || rawAvailable === false
      || rawAvailable === 1 || rawAvailable === 0 || rawAvailable === '1' || rawAvailable === '0';
    if (!menuItemId || !isValid) {
      return res.status(400).json({ ok: false, message: 'Every availability change needs a menuItemId and itemAvailable value.' });
    }
    changes.set(menuItemId, rawAvailable === true || rawAvailable === 1 || rawAvailable === '1');
  }

  if (changes.size === 0) {
    return res.status(400).json({ ok: false, message: 'Select at least one availability change before saving.' });
  }
  if (changes.size > 200) {
    return res.status(400).json({ ok: false, message: 'A maximum of 200 items can be saved at once.' });
  }

  let transaction;
  let transactionStarted = false;
  try {
    const pool = await poolPromise;
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    transactionStarted = true;

    const savedItems = [];
    for (const [menuItemId, itemAvailable] of changes.entries()) {
      const result = await transaction.request()
        .input('MenuItmId', sql.VarChar(10), menuItemId)
        .input('ItemNotAvailable', sql.Bit, itemAvailable ? 0 : 1)
        .input('EditedBy', sql.VarChar(10), editedBy)
        .query(`
          UPDATE dbo.Tbl_MenuItems
          SET ItemNotAvailable = @ItemNotAvailable,
              LastEditDate = GETDATE(),
              EditedBy = @EditedBy
          OUTPUT
            LTRIM(RTRIM(INSERTED.MenuItmId)) AS MenuItmId,
            LTRIM(RTRIM(INSERTED.MenuItmDes)) AS MenuItmDes,
            CAST(CASE WHEN ISNULL(INSERTED.ItemNotAvailable, 0) = 1 THEN 0 ELSE 1 END AS bit) AS ItemAvailable,
            INSERTED.ItemNotAvailable AS ItemNotAvailable,
            DELETED.ItemNotAvailable AS PreviousItemNotAvailable
          WHERE LTRIM(RTRIM(MenuItmId)) = @MenuItmId
        `);
      const item = result.recordset?.[0];
      if (!item) throw new Error(`Menu item ${menuItemId} was not found.`);

      // The unavailable flag alone only affects the order screens. The menu card
      // additionally hides the item through DisplayInFront, so both are written
      // here: 0 when the item is marked unavailable, 1 when it comes back.
      try {
        await setMenuItemDisplayInFront(transaction.request(), menuItemId, itemAvailable ? '1' : '0');
      } catch (displayError) {
        // Never lose the availability change because the menu-card flag could
        // not be written; the failure is logged for the supervisor instead.
        console.log('[KDS] DisplayInFront update failed for', menuItemId, displayError?.message ?? displayError);
      }

      savedItems.push(item);
    }

    const newlyUnavailable = savedItems
      .filter((item) => {
        const previousUnavailable = item.PreviousItemNotAvailable === true || Number(item.PreviousItemNotAvailable) === 1;
        const currentUnavailable = item.ItemNotAvailable === true || Number(item.ItemNotAvailable) === 1;
        return !previousUnavailable && currentUnavailable;
      })
      .map((item) => ({
        itemId: String(item.MenuItmId ?? '').trim(),
        itemName: String(item.MenuItmDes ?? '').trim(),
      }));

    let notification = null;
    if (newlyUnavailable.length > 0) {
      const title = newlyUnavailable.length === 1
        ? 'UNAVAILABLE ITEM LIST UPDATED'
        : 'UNAVAILABLE ITEMS LIST UPDATED';
      const message = newlyUnavailable.length === 1
        ? 'An item was marked unavailable. Please review the unavailable-item list.'
        : `${newlyUnavailable.length} items were marked unavailable. Please review the unavailable-item list.`;
      // Keep only the latest item-availability notification in the database.
      // Delete child rows first because they reference their header row.
      await transaction.request().query(`
        DELETE ni
        FROM dbo.Tbl_AppNotificationItems ni
        INNER JOIN dbo.Tbl_AppNotifications n ON n.NotificationId = ni.NotificationId
        WHERE UPPER(LTRIM(RTRIM(n.NotificationType))) = 'IT';
        DELETE FROM dbo.Tbl_AppNotifications
        WHERE UPPER(LTRIM(RTRIM(NotificationType))) = 'IT';
      `);

      const notificationResult = await transaction.request()
        .input('TargetDeviceId', sql.NVarChar(128), '*') // * is the all-device broadcast target.
        .input('NotificationType', sql.NVarChar(40), 'IT')
        .input('NotificationKind', sql.NVarChar(50), 'kds-item-unavailable')
        .input('Title', sql.NVarChar(160), title)
        .input('Message', sql.NVarChar(500), message)
        .input('ItemCode', sql.NVarChar(50), newlyUnavailable.length === 1 ? newlyUnavailable[0].itemId : 'MULTIPLE')
        .query(`
          INSERT INTO dbo.Tbl_AppNotifications
            (TargetDeviceId, NotificationType, NotificationKind, Title, Message, ItemCode, ExpiresAt)
          OUTPUT INSERTED.NotificationId, INSERTED.CreatedAt
          VALUES
            (@TargetDeviceId, @NotificationType, @NotificationKind, @Title, @Message, @ItemCode, DATEADD(DAY, 1, SYSDATETIME()))
        `);
      notification = notificationResult.recordset?.[0] ?? null;
      for (const item of newlyUnavailable) {
        await transaction.request()
          .input('NotificationId', sql.BigInt, notification.NotificationId)
          .input('ItemCode', sql.NVarChar(50), item.itemId)
          .input('ItemName', sql.NVarChar(160), item.itemName)
          .query(`
            INSERT INTO dbo.Tbl_AppNotificationItems (NotificationId, ItemCode, ItemName)
            VALUES (@NotificationId, @ItemCode, @ItemName)
          `);
      }
    }

    await transaction.commit();
    transactionStarted = false;
    return res.json({
      ok: true,
      items: savedItems.map((item) => ({
        menuItemId: String(item.MenuItmId ?? '').trim(),
        itemName: String(item.MenuItmDes ?? '').trim(),
        itemAvailable: item.ItemAvailable === true || Number(item.ItemAvailable) === 1,
      })),
      unavailableItems: newlyUnavailable,
      notification,
    });
  } catch (error) {
    if (transactionStarted && transaction) {
      try { await transaction.rollback(); } catch (_) {}
    }
    console.log('[KDS] save availability batch error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// Kitchen Display System order queue
// Tbl_KOTBOTHeder.ProStatus is the source of truth:
//   S = waiting / TO DO, P = IN PROGRESS, D = DONE.
// The KDS/BDS queue is now read straight from dbo.Tbl_KOTBOTHeder — the same
// table the status update writes to — filtered to the POS business day held in
// dbo.Tbl_InvProfile.CurDate. [Type] (KOT/BOT) is returned unchanged and shown
// per line; the DONE column shows every line finished during that business day.
const normalizeKdsProStatus = (value) => {
  const status = String(value ?? '').trim().toUpperCase();
  return status === 'P' || status === 'D' ? status : 'S';
};


// ─── KDS / BDS day-end historical report ────────────────────────────────────
// A read-only analysis of ONE business day: every KOT/BOT line of that day is
// classified with the same rules the live board uses (To Do thresholds in
// minutes, In Progress in % of the item's own prep time), then rolled up to
// order level. Nothing here touches the live queue, and every read is NOLOCK so
// the report can never block a steward who is saving a bill.
const KDS_REPORT_AMBER_FALLBACK_PERCENT = 80;

/** Round to one decimal without dragging floating point noise along. */
const kdsRound1 = (value) => Math.round((Number(value) || 0) * 10) / 10;

const kdsDayReportHandler = async (req, res) => {
  try {
    const requestedType = String(req.query.type ?? '').trim().toUpperCase().slice(0, 1);
    if (!['K', 'B'].includes(requestedType)) {
      return res.status(400).json({ ok: false, message: "type must be 'K' (kitchen) or 'B' (bar)." });
    }

    const pool = await poolPromise;
    // Default is the POS working day, ?date=YYYY-MM-DD reads any earlier day.
    const businessDate = await kdsBusinessDateOf(pool, req.query.date);

    const configResult = await pool.request().query(`
      SELECT TOP (1)
        CAST(ToDoAmberWaitingDuration AS float) AS ToDoAmberWaitingDuration,
        CAST(ToDoRedWaitingDuration AS float)   AS ToDoRedWaitingDuration,
        CAST(InProAmberWaitingDuration AS float) AS InProAmberWaitingDuration
      FROM dbo.Tbl_KduBduPhp WITH (NOLOCK)
    `);
    const configRow = configResult.recordset?.[0] ?? {};
    const toDoAmberMinutes = Math.max(0, Number(configRow.ToDoAmberWaitingDuration) || 0);
    const toDoRedMinutes = Math.max(0, Number(configRow.ToDoRedWaitingDuration) || 0);
    const rawAmberPercent = Math.max(0, Number(configRow.InProAmberWaitingDuration) || 0);
    const amberPercent = rawAmberPercent > 0 ? rawAmberPercent : KDS_REPORT_AMBER_FALLBACK_PERCENT;

    const effectivePlaced = KDS_EFFECTIVE_PLACED_SQL('k');
    const result = await pool.request()
      .input('Type', sql.VarChar(2), requestedType)
      .input('BusinessDate', sql.VarChar(10), businessDate)
      .query(`
        SELECT
          LTRIM(RTRIM(k.OrderNo))   AS OrderNo,
          LTRIM(RTRIM(k.TableNo))   AS TableNo,
          LTRIM(RTRIM(k.Invoiceno)) AS InvoiceNo,
          LTRIM(RTRIM(ISNULL(k.ProStatus, 'S'))) AS ProStatus,
          -- Minutes spent waiting for the kitchen to start the line.
          CAST(CASE
            WHEN ${effectivePlaced} >= ${KDS_LEGACY_DATETIME_SQL}
             AND k.ProStarted >= ${KDS_LEGACY_DATETIME_SQL}
              THEN DATEDIFF(SECOND, ${effectivePlaced}, k.ProStarted) / 60.0
            WHEN ${effectivePlaced} >= ${KDS_LEGACY_DATETIME_SQL}
              THEN DATEDIFF(SECOND, ${effectivePlaced},
                     CASE WHEN k.ProDone >= ${KDS_LEGACY_DATETIME_SQL} THEN k.ProDone ELSE GETDATE() END) / 60.0
            ELSE NULL
          END AS float) AS WaitMinutes,
          -- Minutes spent actually preparing it (start -> done).
          CAST(CASE
            WHEN k.ProStarted >= ${KDS_LEGACY_DATETIME_SQL}
             AND k.ProDone >= ${KDS_LEGACY_DATETIME_SQL}
              THEN DATEDIFF(SECOND, k.ProStarted, k.ProDone) / 60.0
            WHEN k.ProStarted >= ${KDS_LEGACY_DATETIME_SQL}
              THEN DATEDIFF(SECOND, k.ProStarted, GETDATE()) / 60.0
            ELSE ISNULL(k.ProDuration, 0)
          END AS float) AS ExecMinutes,
          CAST(ISNULL(m.PrepDuration, 0) AS float) AS PrepDuration
        FROM dbo.Tbl_KOTBOTHeder k WITH (NOLOCK)
        -- One deterministic menu row per item code; a plain JOIN would repeat
        -- the line once per price/location version and double the counts.
        OUTER APPLY (
          SELECT TOP (1) CAST(ISNULL(mi.PrepDuration, 0) AS float) AS PrepDuration
          FROM dbo.Tbl_MenuItems mi WITH (NOLOCK)
          WHERE LTRIM(RTRIM(mi.MenuItmId)) = LTRIM(RTRIM(k.ItemCode))
          ORDER BY LTRIM(RTRIM(mi.MenuItmDes)) ASC
        ) m
        WHERE (@Type = '' OR LEFT(UPPER(LTRIM(RTRIM(k.[Type]))), 1) = @Type)
          -- Historical day: the live board's DocketPrinted = 'N' guard is NOT
          -- applied here, because a settled docket is exactly what we want.
          AND (
            ${kdsDayKeySql('k.KBDate')} = @BusinessDate
            OR ${kdsDayKeySql('k.TxnDate')} = @BusinessDate
          )
      `);

    const lines = result.recordset ?? [];
    const orders = new Map();
    const RANK = { normal: 0, amber: 1, red: 2 };

    lines.forEach((row) => {
      const orderKey = `${String(row.OrderNo ?? '').trim()}|${String(row.TableNo ?? '').trim()}|${String(row.InvoiceNo ?? '').trim()}`;
      const waitMinutes = Number(row.WaitMinutes);
      const execMinutes = Number(row.ExecMinutes);
      const prepMinutes = Math.max(0, Number(row.PrepDuration) || 0);
      const hasWait = Number.isFinite(waitMinutes);
      const hasExec = Number.isFinite(execMinutes);

      // ── Phase 1: how long the line sat in TO DO ───────────────────────────
      // Absolute minute thresholds from Tbl_KduBduPhp, exactly like the board.
      const waitRed = toDoRedMinutes > 0 && hasWait && waitMinutes >= toDoRedMinutes;
      const waitAmber = toDoAmberMinutes > 0 && hasWait && waitMinutes >= toDoAmberMinutes;
      const todoLevel = waitRed ? 'red' : waitAmber ? 'amber' : 'normal';

      // ── Phase 2: how long it took once IN PROGRESS ────────────────────────
      // Percentage of the dish's own prep time, exactly like the board.
      const execRed = prepMinutes > 0 && hasExec && execMinutes >= prepMinutes;
      const execAmber = prepMinutes > 0 && hasExec && execMinutes >= (prepMinutes * amberPercent) / 100;
      const progressLevel = execRed ? 'red' : execAmber ? 'amber' : 'normal';

      const level = RANK[todoLevel] > RANK[progressLevel] ? todoLevel : progressLevel;

      // How far past its own target the line finished: prep time when the dish
      // has one, otherwise the To Do red threshold.
      const target = prepMinutes > 0 ? prepMinutes : toDoRedMinutes > 0 ? toDoRedMinutes : toDoAmberMinutes;
      const spent = (hasWait ? waitMinutes : 0) + (hasExec ? execMinutes : 0);
      const overdueMinutes = target > 0 ? Math.max(0, spent - target) : 0;

      const previous = orders.get(orderKey) ?? {
        orderNo: String(row.OrderNo ?? '').trim(),
        tableNo: String(row.TableNo ?? '').trim(),
        invoiceNo: String(row.InvoiceNo ?? '').trim(),
        level: 'normal',
        todoLevel: 'normal',
        progressLevel: 'normal',
        completed: true,
        maxWaitMinutes: 0,
        maxExecMinutes: 0,
        overdueMinutes: 0,
        lines: 0,
      };
      previous.lines += 1;
      // Each phase keeps its own worst line, so "amber in To Do" and "amber in
      // In Progress" are measured independently — an order can be amber in
      // both, or red in one and clean in the other.
      previous.todoLevel = RANK[todoLevel] > RANK[previous.todoLevel] ? todoLevel : previous.todoLevel;
      previous.progressLevel = RANK[progressLevel] > RANK[previous.progressLevel] ? progressLevel : previous.progressLevel;
      previous.level = RANK[level] > RANK[previous.level] ? level : previous.level;
      previous.completed = previous.completed && String(row.ProStatus ?? '').toUpperCase() === 'D';
      previous.maxWaitMinutes = Math.max(previous.maxWaitMinutes, hasWait ? waitMinutes : 0);
      previous.maxExecMinutes = Math.max(previous.maxExecMinutes, hasExec ? execMinutes : 0);
      previous.overdueMinutes = Math.max(previous.overdueMinutes, overdueMinutes);
      orders.set(orderKey, previous);
    });

    const orderList = [...orders.values()];
    const totalOrders = orderList.length;
    const percentOf = (value, total) => (total > 0 ? Math.round((value / total) * 1000) / 10 : 0);
    const countLevel = (phase, level) => orderList.filter((order) => order[phase] === level).length;

    // The four KPI numbers the board asks for: amber/red split by phase.
    const todoAmber = countLevel('todoLevel', 'amber');
    const todoRed = countLevel('todoLevel', 'red');
    const progressAmber = countLevel('progressLevel', 'amber');
    const progressRed = countLevel('progressLevel', 'red');

    const escalated = orderList.filter((order) => order.level !== 'normal');
    const completedOrders = orderList.filter((order) => order.completed).length;
    const completedUnderAlert = escalated.filter((order) => order.completed).length;
    const overdueSum = escalated.reduce((total, order) => total + order.overdueMinutes, 0);

    const worstOrders = [...escalated]
      .sort((a, b) => b.overdueMinutes - a.overdueMinutes || b.maxWaitMinutes - a.maxWaitMinutes)
      .slice(0, 8)
      .map((order) => ({
        orderNo: order.orderNo,
        tableNo: order.tableNo,
        level: order.level,
        todoLevel: order.todoLevel,
        progressLevel: order.progressLevel,
        completed: order.completed,
        waitMinutes: kdsRound1(order.maxWaitMinutes),
        prepMinutes: kdsRound1(order.maxExecMinutes),
        overdueMinutes: kdsRound1(order.overdueMinutes),
      }));

    return res.json({
      ok: true,
      type: requestedType,
      date: businessDate,
      source: 'Tbl_KOTBOTHeder (NOLOCK)',
      waitingConfig: {
        toDoAmberMinutes,
        toDoRedMinutes,
        inProgressAmberPercent: amberPercent,
      },
      totals: {
        orders: totalOrders,
        lines: lines.length,
        completedOrders,
        completedNotDone: totalOrders - completedOrders,
      },
      kpi: {
        // ── the four cards ────────────────────────────────────────────────
        todo: {
          amberOrders: todoAmber,
          amberPercent: percentOf(todoAmber, totalOrders),
          redOrders: todoRed,
          redPercent: percentOf(todoRed, totalOrders),
          normalOrders: totalOrders - todoAmber - todoRed,
          normalPercent: percentOf(totalOrders - todoAmber - todoRed, totalOrders),
        },
        inProgress: {
          amberOrders: progressAmber,
          amberPercent: percentOf(progressAmber, totalOrders),
          redOrders: progressRed,
          redPercent: percentOf(progressRed, totalOrders),
          normalOrders: totalOrders - progressAmber - progressRed,
          normalPercent: percentOf(totalOrders - progressAmber - progressRed, totalOrders),
        },
        // ── day context used by the summary row and the footnotes ─────────
        escalatedOrders: escalated.length,
        escalatedPercent: percentOf(escalated.length, totalOrders),
        completedUnderAlert,
        completedUnderAlertPercent: percentOf(completedUnderAlert, escalated.length),
        avgOverdueMinutes: escalated.length > 0 ? kdsRound1(overdueSum / escalated.length) : 0,
      },
      worstOrders,
    });
  } catch (error) {
    console.log('[KDS] day report error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
};

app.get('/api/kds/day-report', kdsDayReportHandler);

// ── Customer capture for the Billing popup ─────────────────────────────────
// Phone OR email (never both):
//   1. lookup the detail in dbo.Tbl_CustomerMaster (RegTel / CusEmail)
//   2. known customer  → reuse the CusCode, only the table contact is written
//      new customer    → CusCode from dbo.Tbl_TxnNumbers (TxnType 'CC', next = TxnNo + 1)
//                        and a row is inserted into Tbl_CustomerMaster
//   3. the (TableNo, ContactNo, CusEmail) triple is written to the TEMPORARY
//      table dbo.Tbl_CusTableContact, which is the hand-off buffer for billing.
const CUS_TABLE_CONTACT = 'dbo.Tbl_CusTableContact';
const CUS_MASTER = 'dbo.Tbl_CustomerMaster';
const CUS_TXN_TYPE = 'CC';

const normaliseContact = (value, max) => String(value ?? '').trim().slice(0, max);
const isPhoneLike = (value) => /^[0-9+\-\s()]{6,}$/.test(String(value ?? '').trim());
const isEmailLike = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value ?? '').trim());

// One shared query: find a customer by phone (RegTel) or email (CusEmail).
const findCustomerByContact = async (pool, phone, email, request) => {
  const req = request ?? pool.request();
  req.input('RegTel', sql.Char(15), phone || '');
  req.input('CusEmail', sql.VarChar(50), email || '');
  const result = await req.query(`
    SELECT TOP (1) CusCode, CusName, LTRIM(RTRIM(RegTel)) AS RegTel, LTRIM(RTRIM(ISNULL(CusEmail,''))) AS CusEmail
    FROM ${CUS_MASTER} WITH (NOLOCK)
    WHERE (@RegTel <> '' AND LTRIM(RTRIM(ISNULL(RegTel,''))) = LTRIM(RTRIM(@RegTel)))
       OR (@CusEmail <> '' AND LOWER(LTRIM(RTRIM(ISNULL(CusEmail,'')))) = LOWER(LTRIM(RTRIM(@CusEmail))))
    ORDER BY CASE WHEN @RegTel <> '' AND LTRIM(RTRIM(ISNULL(RegTel,''))) = LTRIM(RTRIM(@RegTel)) THEN 0 ELSE 1 END
  `);
  return result.recordset?.[0] ?? null;
};

// Which database / server is this pool actually talking to, and can it see the
// three tables the customer popup needs? "Invalid object name" almost always
// means the table was created in a different database, so the answer is logged
// and returned to the tablet instead of a bare 500.
const describeCustomerTables = async (pool) => {
  const result = await pool.request().query(`
    SELECT DB_NAME() AS DbName,
           @@SERVERNAME AS ServerName,
           OBJECT_ID('dbo.Tbl_CusTableContact') AS ContactTableId,
           OBJECT_ID('dbo.Tbl_CustomerMaster') AS MasterTableId,
           OBJECT_ID('dbo.Tbl_TxnNumbers') AS TxnTableId
  `);
  const row = result.recordset?.[0] ?? {};
  return {
    database: String(row.DbName ?? '').trim(),
    server: String(row.ServerName ?? '').trim(),
    contactTable: Number(row.ContactTableId ?? 0) > 0,
    masterTable: Number(row.MasterTableId ?? 0) > 0,
    txnTable: Number(row.TxnTableId ?? 0) > 0,
  };
};

const contactTableMissingMessage = (info) =>
  `Customer table "${'dbo.Tbl_CusTableContact'}" is not in database "${info.database}" on "${info.server}" — `
  + 'create it in THAT database (or fix DB_NAME in sysConfig.json).';

const isMissingObjectError = (error) => /invalid object name/i.test(String(error?.message ?? ''));

// Turn a raw SQL error into something the steward can read, and log the truth.
const customerErrorResponse = async (error, fallbackMessage) => {
  if (!isMissingObjectError(error)) return { status: 500, message: fallbackMessage };
  try {
    const info = await describeCustomerTables(await poolPromise);
    console.log('[KDS] customer table check →', JSON.stringify(info));
    return { status: 500, message: contactTableMissingMessage(info) };
  } catch (diagError) {
    console.log('[KDS] customer table check failed:', diagError?.message ?? diagError);
    return { status: 500, message: fallbackMessage };
  }
};

app.get('/api/kds/customer-diagnostics', async (_req, res) => {
  try {
    const pool = await poolPromise;
    const info = await describeCustomerTables(pool);
    console.log('[KDS] customer diagnostics →', JSON.stringify(info));
    return res.json({ ok: true, data: info });
  } catch (error) {
    console.log('[KDS] customer diagnostics failed:', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

app.get('/api/kds/customer-lookup', async (req, res) => {
  const phone = normaliseContact(req.query.phone, 15);
  const email = normaliseContact(req.query.email, 50);
  if (!phone && !email) {
    return res.status(400).json({ ok: false, message: 'Enter a phone number or an email address.' });
  }
  if (phone && !isPhoneLike(phone)) {
    return res.status(400).json({ ok: false, message: 'Enter a valid phone number.' });
  }
  if (email && !isEmailLike(email)) {
    return res.status(400).json({ ok: false, message: 'Enter a valid email address.' });
  }
  try {
    const pool = await poolPromise;
    const row = await findCustomerByContact(pool, phone, email);
    return res.json({
      ok: true,
      data: row
        ? {
          found: true,
          cusCode: String(row.CusCode ?? '').trim(),
          cusName: String(row.CusName ?? '').trim(),
          regTel: String(row.RegTel ?? '').trim(),
          cusEmail: String(row.CusEmail ?? '').trim(),
        }
        : { found: false, cusCode: '', cusName: '', regTel: phone, cusEmail: email },
    });
  } catch (error) {
    console.log('[KDS] customer lookup failed:', error?.message ?? error);
    const failure = await customerErrorResponse(error, 'Unable to look up the customer.');
    return res.status(failure.status).json({ ok: false, message: failure.message });
  }
});

// What is already buffered for this table (shown when the popup re-opens).
app.get('/api/kds/customer-contact', async (req, res) => {
  const tableNo = normaliseContact(req.query.tableNo, 10);
  if (!tableNo) return res.status(400).json({ ok: false, message: 'tableNo is required.' });
  try {
    const pool = await poolPromise;
    const result = await pool.request()
      .input('TableNo', sql.Char(10), tableNo)
      .query(`
        SELECT TOP (1) LTRIM(RTRIM(TableNo)) AS TableNo,
               LTRIM(RTRIM(ISNULL(ContactNo,''))) AS ContactNo,
               LTRIM(RTRIM(ISNULL(CusEmail,''))) AS CusEmail
        FROM ${CUS_TABLE_CONTACT} WITH (NOLOCK)
        WHERE LTRIM(RTRIM(TableNo)) = @TableNo
      `);
    const row = result.recordset?.[0] ?? null;
    const contactNo = String(row?.ContactNo ?? '').trim();
    const cusEmail = String(row?.CusEmail ?? '').trim();
    if (!row || (!contactNo && !cusEmail)) {
      return res.json({ ok: true, data: null });
    }
    // Fill in the name from the master so the popup can show the full record.
    const master = await findCustomerByContact(pool, contactNo, cusEmail);
    return res.json({
      ok: true,
      data: {
        tableNo: String(row.TableNo ?? '').trim(),
        contactNo,
        cusEmail,
        cusCode: String(master?.CusCode ?? '').trim(),
        cusName: String(master?.CusName ?? '').trim(),
        mode: contactNo ? 'phone' : 'email',
      },
    });
  } catch (error) {
    console.log('[KDS] customer contact read failed:', error?.message ?? error);
    const failure = await customerErrorResponse(error, 'Unable to read the saved customer details.');
    return res.status(failure.status).json({ ok: false, message: failure.message });
  }
});

app.post('/api/kds/customer-capture', async (req, res) => {
  const body = req.body ?? {};
  const tableNo = normaliseContact(body.tableNo, 10);
  const phone = normaliseContact(body.phone, 15);
  const email = normaliseContact(body.email, 50);
  const requestedName = normaliseContact(body.customerName, 200);
  const locCode = normaliseContact(body.locCode, 10) || '01';
  const updatedBy = normaliseContact(body.updatedBy, 60) || 'Billing';

  if (!tableNo) return res.status(400).json({ ok: false, message: 'No table is selected for this bill.' });
  // Exactly one contact: phone OR email. Never both, never none.
  if (phone && email) {
    return res.status(400).json({ ok: false, message: 'Enter a phone number or an email address, not both.' });
  }
  if (!phone && !email) {
    return res.status(400).json({ ok: false, message: 'Enter a phone number or an email address.' });
  }
  if (phone && !isPhoneLike(phone)) return res.status(400).json({ ok: false, message: 'Enter a valid phone number.' });
  if (email && !isEmailLike(email)) return res.status(400).json({ ok: false, message: 'Enter a valid email address.' });

  let transaction = null;
  try {
    const pool = await poolPromise;
    const existing = await findCustomerByContact(pool, phone, email);
    let cusCode = String(existing?.CusCode ?? '').trim();
    let cusName = String(requestedName || existing?.CusName || '').trim();
    let created = false;

    if (!cusCode) {
      if (!cusName) {
        return res.status(400).json({ ok: false, message: 'Enter the customer name for a new customer.' });
      }
      // New customer: the code must be allocated inside the same transaction
      // that consumes the number, otherwise two tills can mint the same CusCode.
      transaction = pool.transaction ? new sql.Transaction(pool) : null;
      if (!transaction) {
        return res.status(500).json({ ok: false, message: 'Unable to open a database transaction.' });
      }
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      const txnReq = new sql.Request(transaction);
      txnReq.input('LocCode', sql.VarChar(10), locCode);
      txnReq.input('TxnType', sql.VarChar(10), CUS_TXN_TYPE);
      const txnResult = await txnReq.query(`
        SELECT Prefix, TxnNo
        FROM dbo.Tbl_TxnNumbers WITH (UPDLOCK, HOLDLOCK)
        WHERE LTRIM(RTRIM(LocCode)) = LTRIM(RTRIM(@LocCode))
          AND LTRIM(RTRIM(TxnType)) = @TxnType
      `);
      const txnRow = txnResult.recordset?.[0];
      if (!txnRow) {
        await transaction.rollback();
        transaction = null;
        return res.status(400).json({
          ok: false,
          message: `No ${CUS_TXN_TYPE} row in Tbl_TxnNumbers for location ${locCode}. Set it up in System Setting first.`,
        });
      }
      const prefix = String(txnRow.Prefix ?? '').trim() || 'A';
      const nextNo = (Number(txnRow.TxnNo) || 0) + 1;
      cusCode = (prefix + String(nextNo).padStart(6, '0')).substring(0, 10);

      const bumpReq = new sql.Request(transaction);
      bumpReq.input('LocCode', sql.VarChar(10), locCode);
      bumpReq.input('TxnType', sql.VarChar(10), CUS_TXN_TYPE);
      bumpReq.input('NextNo', sql.Float, nextNo);
      await bumpReq.query(`
        UPDATE dbo.Tbl_TxnNumbers SET TxnNo = @NextNo
        WHERE LTRIM(RTRIM(LocCode)) = LTRIM(RTRIM(@LocCode))
          AND LTRIM(RTRIM(TxnType)) = @TxnType
      `);

      // Same column set the existing /api/customer/save uses. Columns this
      // screen has no value for get '' / 0 so NOT NULL constraints hold.
      const insertReq = new sql.Request(transaction);
      insertReq.input('LocCode', sql.Char(10), locCode);
      insertReq.input('CusCode', sql.Char(10), cusCode);
      insertReq.input('CusName', sql.VarChar(200), cusName);
      insertReq.input('RegTel', sql.Char(15), phone || '');
      insertReq.input('CusEmail', sql.VarChar(50), email || '');
      await insertReq.query(`
        INSERT INTO ${CUS_MASTER} (
          LocCode, CusCode, CusName, CusAdd1, CusAdd2, CusAdd3, CusAdd4,
          RegTel, DelRefNo, CusEmail, CusWeb, Enable, CreditCustomer,
          CreditLimit, UsedCredit, Rmks, LoyalCus, CreatedBy, CreateDateTime,
          DeleveryCustomer, DisPre, AllowComplimentry, voiceprompt, notice,
          CusBehaviour, BlackList, BlackListRemarks
        )
        VALUES (
          @LocCode, @CusCode, @CusName, '', '', '', '',
          @RegTel, @RegTel, @CusEmail, '', 1, 0,
          0, 0, '', 0, 'Billing', GETDATE(),
          0, 0, 0, '', '',
          4, 0, ''
        )
      `);
      await transaction.commit();
      transaction = null;
      created = true;
    } else if (!cusName && existing?.CusName) {
      cusName = String(existing.CusName).trim();
    }

    // Temporary hand-off table: one row per table. Blank side goes in as ' '
    // because all three columns are NOT NULL.
    await pool.request()
      .input('TableNo', sql.Char(10), tableNo)
      .input('ContactNo', sql.VarChar(50), phone || ' ')
      .input('CusEmail', sql.VarChar(50), email || ' ')
      .query(`
        DELETE FROM ${CUS_TABLE_CONTACT} WHERE LTRIM(RTRIM(TableNo)) = @TableNo;
        INSERT INTO ${CUS_TABLE_CONTACT} (TableNo, ContactNo, CusEmail)
        VALUES (@TableNo, @ContactNo, @CusEmail);
      `);

    return res.json({
      ok: true,
      data: { tableNo, cusCode, cusName, phone, email, created, updatedBy },
    });
  } catch (error) {
    if (transaction) {
      try { await transaction.rollback(); } catch (_) { /* already gone */ }
    }
    console.log('[KDS] customer capture failed:', error?.message ?? error);
    const failure = await customerErrorResponse(error, 'Unable to save the customer details.');
    return res.status(failure.status).json({ ok: false, message: failure.message });
  }
});

app.get('/api/kds/orders', async (req, res) => {
  try {
    // KDS queue switch uses the first Type character: K = Kitchen, B = Bar.
    // This also accepts existing KOT/BOT values without mixing both queues.
    const requestedType = String(req.query.type ?? '').trim().toUpperCase().slice(0, 1);
    const pool = await poolPromise;
    const businessDate = await kdsBusinessDateOf(pool, req.query.date);
    // How long a finished line stays in the DONE column. The device picks this in
    // Settings > System Setting; 0 (or a missing value) keeps the whole POS
    // business day. Anything else is a rolling minute window measured with the
    // SQL Server clock, the same clock ProDone is written with.
    const requestedDoneMinutes = Number(req.query.doneMinutes ?? KDS_DONE_WINDOW_DEFAULT);
    const doneWindowMinutes = Number.isFinite(requestedDoneMinutes)
      ? Math.min(KDS_DONE_WINDOW_MAX_MINUTES, Math.max(0, Math.floor(requestedDoneMinutes)))
      : KDS_DONE_WINDOW_DEFAULT;

    // The physical KOT/BOT table is the only source. The live queue used to read
    // Vw_KOTBOTHder, but that view repeats a line when its menu-assignment join
    // matches more than once, and a view row that does not map back to exactly
    // one physical row cannot be updated — the item silently jumped back on the
    // next poll. Reading the same rows the UPDATE targets removes both problems.
    const result = await pool.request()
      .input('Type', sql.VarChar(2), requestedType)
      .input('BusinessDate', sql.VarChar(10), businessDate)
      .input('DoneMinutes', sql.Int, doneWindowMinutes)
      .query(`
        SELECT
          LTRIM(RTRIM(k.OrderNo))   AS OrderNo,
          LTRIM(RTRIM(k.OrderMode)) AS OrderMode,
          LTRIM(RTRIM(k.[Type]))    AS KOTBOTType,
          LTRIM(RTRIM(k.TableNo))   AS TableNo,
          LTRIM(RTRIM(k.Steward))   AS Steward,
          COALESCE(
            NULLIF(LTRIM(RTRIM(u.UserName)), ''),
            NULLIF(LTRIM(RTRIM(u.LoginName)), ''),
            LTRIM(RTRIM(k.Steward))
          ) AS StewardName,
          LTRIM(RTRIM(k.Cashier))   AS Cashier,
          LTRIM(RTRIM(k.ItemCode))  AS ItemCode,
          CAST(k.ItmQty AS float)   AS ItmQty,
          LTRIM(RTRIM(k.ItmRmks))   AS ItmRmks,
          LTRIM(RTRIM(k.Invoiceno)) AS InvoiceNo,
          LTRIM(RTRIM(k.LocCode))   AS LocCode,
          LTRIM(RTRIM(ISNULL(k.ProStatus, 'S'))) AS ProStatus,
          -- BirthNo separates two lines of the same item inside one order, so
          -- the board can use it as a stable per-line identity.
          CAST(ISNULL(k.BirthNo, 0) AS float) AS BirthNo,
          -- Wall-clock text + offset: a raw POS datetime would be read as UTC
          -- by the mssql driver and every card would shift by 5h30m.
          ${kdsIsoTimestamp('k.PlacedTime')}  AS PlacedTime,
          ${kdsIsoTimestamp('k.ProStarted')}  AS ProStarted,
          ${kdsIsoTimestamp('k.ProDone')}     AS ProDone,
          ${kdsIsoTimestamp('k.KBDate')}      AS KBDate,
          ${kdsEffectivePlacedIso('k')} AS EffectivePlacedTime,
          CAST(ISNULL(m.PrepDuration, 0) AS float) AS PrepDuration,
          -- Tbl_KOTBOTHeder has no MenuItmDes column (the view supplied one), so
          -- the description comes from the menu master with the code as fallback.
          LTRIM(RTRIM(ISNULL(NULLIF(m.MenuItmDes, ''), k.ItemCode))) AS MenuItmDes
        FROM dbo.Tbl_KOTBOTHeder k WITH (NOLOCK)
        -- Exactly one lookup row per KOT/BOT line. Tbl_MenuItems can hold more
        -- than one row for the same MenuItmId (per location / price version) and
        -- Tbl_UserDetails can repeat a UserId, and a plain LEFT JOIN then repeats
        -- the kitchen line once per match — the board showed the same dish twice
        -- while the table held it only once. TOP (1) with a deterministic ORDER
        -- BY keeps the line single and stable between polls.
        OUTER APPLY (
          SELECT TOP (1)
            LTRIM(RTRIM(m.MenuItmDes)) AS MenuItmDes,
            CAST(ISNULL(m.PrepDuration, 0) AS float) AS PrepDuration
          FROM dbo.Tbl_MenuItems m WITH (NOLOCK)
          WHERE LTRIM(RTRIM(m.MenuItmId)) = LTRIM(RTRIM(k.ItemCode))
          ORDER BY LTRIM(RTRIM(m.MenuItmDes)) ASC
        ) m
        OUTER APPLY (
          SELECT TOP (1)
            LTRIM(RTRIM(u.UserName)) AS UserName,
            LTRIM(RTRIM(u.LoginName)) AS LoginName
          FROM dbo.Tbl_UserDetails u WITH (NOLOCK)
          WHERE LTRIM(RTRIM(u.UserId)) = LTRIM(RTRIM(k.Steward))
          ORDER BY LTRIM(RTRIM(u.UserName)) ASC
        ) u
        WHERE (@Type = ''
           OR LEFT(UPPER(LTRIM(RTRIM(k.[Type]))), 1) = @Type)
          -- The same "still open" filter the status update uses, so every card
          -- shown on the board is actionable.
          AND k.DocketPrinted = 'N'
          -- The POS working day from Tbl_InvProfile.CurDate. TxnDate is also
          -- accepted because a KOT printed just after midnight can carry the
          -- next calendar day in KBDate while belonging to the open business day.
          AND (
            ${kdsDayKeySql('k.KBDate')} = @BusinessDate
            OR ${kdsDayKeySql('k.TxnDate')} = @BusinessDate
          )
          -- DONE window chosen on the display: only recently finished lines are
          -- returned. To Do and In Progress lines are never affected.
          AND (
            @DoneMinutes = 0
            OR ISNULL(k.ProStatus, 'S') <> 'D'
            OR (k.ProDone >= ${KDS_LEGACY_DATETIME_SQL}
                AND k.ProDone >= DATEADD(MINUTE, -@DoneMinutes, GETDATE()))
          )
        -- Oldest arrival first; arrival is PlacedTime when the POS recorded one,
        -- otherwise the KBDate stamp.
        ORDER BY
          ${KDS_EFFECTIVE_PLACED_SQL('k')} ASC,
          k.KBDate ASC,
          k.OrderNo ASC,
          k.ItemCode ASC
      `);

    const configResult = await pool.request().query(`
      SELECT TOP (1)
        CAST(ToDoAmberWaitingDuration AS float) AS ToDoAmberWaitingDuration,
        CAST(ToDoRedWaitingDuration AS float) AS ToDoRedWaitingDuration,
        CAST(InProAmberWaitingDuration AS float) AS InProAmberWaitingDuration
      FROM dbo.Tbl_KduBduPhp WITH (NOLOCK)
    `);
    const configRow = configResult.recordset?.[0] ?? {};

    const items = (result.recordset ?? []).map((row) => ({
      orderNo: String(row.OrderNo ?? '').trim(),
      orderMode: String(row.OrderMode ?? '').trim(),
      type: String(row.KOTBOTType ?? '').trim(),
      tableNo: String(row.TableNo ?? '').trim(),
      steward: String(row.Steward ?? '').trim(),
      stewardName: String(row.StewardName ?? row.Steward ?? '').trim(),
      cashier: String(row.Cashier ?? '').trim(),
      invoiceNo: String(row.InvoiceNo ?? '').trim(),
      itemCode: String(row.ItemCode ?? '').trim(),
      itemName: String(row.MenuItmDes ?? row.ItemCode ?? '').trim(),
      quantity: Number(row.ItmQty ?? 0),
      remarks: String(row.ItmRmks ?? '').trim(),
      birthNo: Number(row.BirthNo ?? 0) || 0,
      status: normalizeKdsProStatus(row.ProStatus),
      // Legacy 1900-01-01 ("not set") is already NULL from SQL; this keeps the
      // contract explicit for any cached or proxied response.
      placedTime: row.EffectivePlacedTime ?? row.PlacedTime ?? row.KBDate ?? null,
      proStarted: row.ProStarted ?? null,
      proDone: row.ProDone ?? null,
      kbDate: row.KBDate ?? null,
      prepDuration: Math.max(0, Number(row.PrepDuration ?? 0) || 0),
    })).filter((item) => item.orderNo && item.itemCode);

    return res.json({
      ok: true,
      businessDate,
      doneWindowMinutes,
      source: 'Tbl_KOTBOTHeder',
      items,
      waitingConfig: {
        // To Do thresholds are absolute minutes.
        toDoAmberMinutes: Math.max(0, Number(configRow.ToDoAmberWaitingDuration) || 0),
        toDoRedMinutes: Math.max(0, Number(configRow.ToDoRedWaitingDuration) || 0),
        // In Progress is a PERCENTAGE of the item's own prep time
        // (Tbl_MenuItems.PrepDuration): amber at InProAmberWaitingDuration %,
        // red at 100 %. It is not a minute value, so it is reported as such.
        inProgressAmberPercent: Math.max(0, Number(configRow.InProAmberWaitingDuration) || 0),
        inProgressAmberMinutes: Math.max(0, Number(configRow.InProAmberWaitingDuration) || 0),
      },
    });
  } catch (error) {
    console.log('[KDS] load KOT/BOT queue error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// KDS/BDS mini performance dashboard — today only, per station (K or B).
// Aggregates today's lines for one station into:
//   • order status counts   (Pending / In Progress / Done — at order level)
//   • order mode counts     (Dine-In / Takeaway / Pickup+Delivery / Other)
//   • average prep time     (order arrival → every item Done)
//   • top items by quantity prepared today
//   • hourly order arrival trend
// The reporting window is selected with ?from=YYYY-MM-DD&to=YYYY-MM-DD
// (defaults to today in Sri Lanka) or ?all=1 for every day on record. The
// server is SQL Server 2008, so no TRY_CONVERT — calendar days are matched by
// rendering datetimes with style 120 and comparing the first 10 characters.
// Data source is dbo.Tbl_KOTBOTHeder only — the same physical table the live
// board reads and the status update writes, so the dashboard can never disagree
// with the queue. Vw_KOTBOTHder is no longer used: it repeats lines when its
// menu join matches twice (inflating quantities) and hides the raw timestamps.
// The default window is the POS business date (Tbl_InvProfile.CurDate).
app.get('/api/kds/dashboard', async (req, res) => {
  try {
    // Station switch matches the live queue: first Type character K/B.
    const requestedType = String(req.query.type ?? '').trim().toUpperCase().slice(0, 1);
    const pool = await poolPromise;

    const orderKeyOf = (row) => `${String(row.OrderNo ?? '').trim()}|${String(row.TableNo ?? '').trim()}|${String(row.InvoiceNo ?? '').trim()}`;

    // Real OrderMode values in production data: TAKEAWAY, DIMING (legacy
    // spelling of DINING), PICK UP and DELEVERY (legacy spelling of DELIVERY).
    // Matching therefore ignores spaces/hyphens and checks the broad stems.
    // TableNo prefixes reinforce the mode: TA- takeaway, PU- pickup, DL-
    // delivery, plain T<digits> dine-in.
    const modeCategoryOf = (rawMode, tableNo) => {
      const value = String(rawMode ?? '').replace(/[\s-]+/g, '').toUpperCase();
      const table = String(tableNo ?? '').trim().toUpperCase();
      if (value.includes('TAKE') || value === 'TA' || value === 'T' || table.startsWith('TA-')) return 'takeaway';
      if (value.includes('PICK') || value === 'PU' || value === 'PK' || table.startsWith('PU-')) return 'pickup';
      if (value.includes('DEL') || value === 'DL' || value === 'DLY' || table.startsWith('DL-')) return 'delivery';
      if (value.includes('DIN') || value.includes('DIM') || value === 'DI' || value === 'D' || value === 'DN' || /^T\d/.test(table)) return 'dineIn';
      return 'other';
    };

    // ── Reporting window ───────────────────────────────────────────────────
    const SRI_LANKA_OFFSET_MS = 330 * 60 * 1000;
    const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
    const MS_PER_DAY = 86_400_000;
    const sriLankaTodayKey = () => new Date(Date.now() + SRI_LANKA_OFFSET_MS).toISOString().slice(0, 10);
    const parseDateParam = (value) => {
      const text = String(value ?? '').trim();
      if (!DATE_KEY_PATTERN.test(text)) return null;
      return Number.isFinite(Date.parse(`${text}T00:00:00Z`)) ? text : null;
    };

    const includeAll = String(req.query.all ?? '') === '1';
    // Default window is the POS working day (Tbl_InvProfile.CurDate), not the
    // phone calendar date, so the dashboard always matches the live board.
    const businessDate = includeAll ? sriLankaTodayKey() : await kdsBusinessDateOf(pool, req.query.date);
    let fromDate = parseDateParam(req.query.from) ?? businessDate;
    let toDate = parseDateParam(req.query.to) ?? fromDate;
    if (fromDate > toDate) {
      const swap = fromDate;
      fromDate = toDate;
      toDate = swap;
    }
    // Cap the window at 62 days so a huge span cannot stall the station.
    if (!includeAll) {
      const spanDays = Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / MS_PER_DAY);
      if (spanDays > 62) {
        toDate = new Date(Date.parse(`${fromDate}T00:00:00Z`) + 62 * MS_PER_DAY).toISOString().slice(0, 10);
      }
    }
    const dashboardColumns = (src, itemNameExpr, prepExpr = '0') => `
          LTRIM(RTRIM(${src}.OrderNo)) AS OrderNo,
          LTRIM(RTRIM(${src}.OrderMode)) AS OrderMode,
          LTRIM(RTRIM(${src}.TableNo)) AS TableNo,
          LTRIM(RTRIM(${src}.Invoiceno)) AS InvoiceNo,
          LTRIM(RTRIM(${src}.ItemCode)) AS ItemCode,
          LTRIM(RTRIM(${src}.[Type])) AS KOTBOTType,
          ${itemNameExpr} AS ItemName,
          CAST(${src}.ItmQty AS float) AS ItmQty,
          LTRIM(RTRIM(ISNULL(${src}.ProStatus, 'S'))) AS ProStatus,
          CAST(${prepExpr} AS float) AS PrepDuration,
          ${src}.KBDate,
          ${src}.PlacedTime,
          ${src}.ProStarted,
          ${src}.ProDone`;

    const typeFilter = (src) => `(@Type = '' OR LEFT(UPPER(LTRIM(RTRIM(${src}.[Type]))), 1) = @Type)`;
    // SQL Server 2008 safe day match: style 120 renders a datetime as
    // 'yyyy-mm-dd hh:mi:ss', so the first 10 characters are the calendar day
    // (and a varchar KBDate in ISO form is simply truncated). TRY_CONVERT is
    // NOT available on this server version.
    const windowFilter = (src) => `(CONVERT(varchar(10), ${src}.KBDate, 120) BETWEEN @From AND @To
          OR (${src}.PlacedTime >= ${KDS_LEGACY_DATETIME_SQL}
              AND CONVERT(varchar(10), ${src}.PlacedTime, 120) BETWEEN @From AND @To))`;

    const baseTableQuery = () => `
        SELECT${dashboardColumns('h', "LTRIM(RTRIM(COALESCE(NULLIF(m.MenuItmDes, ''), h.ItemCode)))", 'ISNULL(m.PrepDuration, 0)')}
        FROM dbo.Tbl_KOTBOTHeder h WITH (NOLOCK)
        -- TOP (1) for the same reason as the live queue: a repeated MenuItmId
        -- in the menu master would otherwise duplicate rows and double-count
        -- quantities in the station dashboard totals.
        OUTER APPLY (
          SELECT TOP (1) LTRIM(RTRIM(m.MenuItmDes)) AS MenuItmDes,
                 ISNULL(m.PrepDuration, 0) AS PrepDuration
          FROM dbo.Tbl_MenuItems m WITH (NOLOCK)
          WHERE LTRIM(RTRIM(m.MenuItmId)) = LTRIM(RTRIM(h.ItemCode))
          ORDER BY LTRIM(RTRIM(m.MenuItmDes)) ASC
        ) m
        WHERE ${typeFilter('h')}${includeAll ? '' : ` AND ${windowFilter('h')}`}
        ORDER BY h.KBDate ASC, h.OrderNo ASC`;

    const runDashboardQuery = async (queryText) => {
      const result = await pool.request()
        .input('Type', sql.VarChar(2), requestedType)
        .input('From', sql.VarChar(10), fromDate)
        .input('To', sql.VarChar(10), toDate)
        .query(queryText);
      return result.recordset ?? [];
    };

    // Single strategy: the physical table inside the window.
    let strategy = 'base-window';
    let rows = [];
    try {
      rows = await runDashboardQuery(baseTableQuery());
    } catch (error) {
      console.log('[KDS] dashboard base-table window query failed:', error?.message ?? error);
      rows = [];
    }

    // Rows without an order/item identity can never be aggregated meaningfully.
    rows = rows.filter((row) => (
      String(row.OrderNo ?? '').trim() && String(row.ItemCode ?? '').trim()
    ));

    console.log(`[KDS] dashboard type=${requestedType || '*'} window=${includeAll ? 'all' : `${fromDate}..${toDate}`} strategy=${strategy} rows=${rows.length}`);

    const orders = new Map();
    const itemTotals = new Map();
    const rawModeCounts = new Map();
    let itemPrepMinutesTotal = 0;
    let itemPrepSamples = 0;

    for (const row of rows) {
      const orderNo = String(row.OrderNo ?? '').trim();
      const itemCode = String(row.ItemCode ?? '').trim();
      if (!orderNo || !itemCode) continue;

      const key = orderKeyOf(row);
      let order = orders.get(key);
      if (!order) {
        order = {
          mode: modeCategoryOf(row.OrderMode, row.TableNo),
          rawMode: String(row.OrderMode ?? '').trim() || '(blank)',
          placedTime: null,
          doneTime: null,
          pendingCount: 0,
          inProgressCount: 0,
          doneCount: 0,
        };
        orders.set(key, order);
        rawModeCounts.set(order.rawMode, (rawModeCounts.get(order.rawMode) ?? 0) + 1);
      }

      const status = normalizeKdsProStatus(row.ProStatus);
      if (status === 'S') order.pendingCount += 1;
      else if (status === 'P') order.inProgressCount += 1;
      else order.doneCount += 1;

      // Effective arrival: a real PlacedTime, otherwise the KBDate stamp.
      // Legacy 1900-01-01 values ("not set" in this NOT NULL schema) are
      // ignored so they can never produce a decades-old prep time.
      const placedMs = kdsMillisOf(row.PlacedTime) ?? kdsMillisOf(row.KBDate);
      const doneMs = kdsMillisOf(row.ProDone);
      if (placedMs != null && (order.placedTime == null || placedMs < order.placedTime)) order.placedTime = placedMs;
      if (doneMs != null && (order.doneTime == null || doneMs > order.doneTime)) order.doneTime = doneMs;

      // Per-line prep time (item arrival → item done) for the secondary average.
      if (status === 'D' && placedMs != null && doneMs != null) {
        const minutes = (doneMs - placedMs) / 60000;
        if (minutes >= 0 && minutes <= 24 * 60) {
          itemPrepMinutesTotal += minutes;
          itemPrepSamples += 1;
        }
      }

      const quantity = Number(row.ItmQty ?? 0) || 0;
      let item = itemTotals.get(itemCode);
      if (!item) {
        item = {
          itemCode,
          itemName: String(row.ItemName ?? itemCode).trim() || itemCode,
          quantity: 0,
          orderKeys: new Set(),
        };
        itemTotals.set(itemCode, item);
      }
      item.quantity += quantity;
      item.orderKeys.add(key);
    }

    // Order-level status: an order is Pending until anything starts, Done once
    // every line is Done, and In Progress in between (including part-done).
    const statusCounts = { pending: 0, inProgress: 0, done: 0 };
    const modeCounts = { dineIn: 0, takeaway: 0, pickup: 0, delivery: 0, other: 0 };
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
    let prepMinutesTotal = 0;
    let prepMinutesSamples = 0;

    for (const order of orders.values()) {
      if (order.doneCount > 0 && order.pendingCount === 0 && order.inProgressCount === 0) statusCounts.done += 1;
      else if (order.pendingCount > 0 && order.inProgressCount === 0 && order.doneCount === 0) statusCounts.pending += 1;
      else statusCounts.inProgress += 1;

      if (order.mode === 'dineIn') modeCounts.dineIn += 1;
      else if (order.mode === 'takeaway') modeCounts.takeaway += 1;
      else if (order.mode === 'pickup') modeCounts.pickup += 1;
      else if (order.mode === 'delivery') modeCounts.delivery += 1;
      else modeCounts.other += 1;

      if (order.placedTime != null) {
        const hour = new Date(order.placedTime).getHours();
        if (hour >= 0 && hour < 24) hourly[hour].count += 1;
      }

      // Average prep time: fully done orders, first arrival → last item done.
      if (order.doneCount > 0 && order.pendingCount === 0 && order.inProgressCount === 0
        && order.placedTime != null && order.doneTime != null) {
        const minutes = (order.doneTime - order.placedTime) / 60000;
        if (minutes >= 0 && minutes <= 24 * 60) {
          prepMinutesTotal += minutes;
          prepMinutesSamples += 1;
        }
      }
    }

    // ── Amber / Red severity ──────────────────────────────────────────────
    // Same two rules as the live board, so the dashboard can never disagree
    // with what the kitchen actually saw:
    //   TO DO        : waiting minutes vs the absolute To Do thresholds
    //   IN PROGRESS  : prep minutes vs a % of the dish's own PrepDuration
    // Both phases are measured for every order, because an order can be amber
    // while waiting AND red while being prepared.
    let toDoAmberMinutes = 0;
    let toDoRedMinutes = 0;
    let inProAmberPercent = KDS_REPORT_AMBER_FALLBACK_PERCENT;
    try {
      const configResult = await pool.request().query(`
        SELECT TOP (1)
          CAST(ToDoAmberWaitingDuration AS float) AS ToDoAmberWaitingDuration,
          CAST(ToDoRedWaitingDuration AS float)   AS ToDoRedWaitingDuration,
          CAST(InProAmberWaitingDuration AS float) AS InProAmberWaitingDuration
        FROM dbo.Tbl_KduBduPhp WITH (NOLOCK)
      `);
      const configRow = configResult.recordset?.[0] ?? {};
      toDoAmberMinutes = Math.max(0, Number(configRow.ToDoAmberWaitingDuration) || 0);
      toDoRedMinutes = Math.max(0, Number(configRow.ToDoRedWaitingDuration) || 0);
      const configuredPercent = Math.max(0, Number(configRow.InProAmberWaitingDuration) || 0);
      inProAmberPercent = configuredPercent > 0 ? configuredPercent : KDS_REPORT_AMBER_FALLBACK_PERCENT;
    } catch (error) {
      console.log('[KDS] dashboard severity config failed:', error?.message ?? error);
    }

    const SEVERITY_RANK = { normal: 0, amber: 1, red: 2 };
    const severityByOrder = new Map();
    const nowMs = Date.now();

    for (const row of rows) {
      const key = orderKeyOf(row);
      const waitStartMs = kdsMillisOf(row.PlacedTime) ?? kdsMillisOf(row.KBDate);
      const startedMs = kdsMillisOf(row.ProStarted);
      const doneMs = kdsMillisOf(row.ProDone);
      const prepMinutes = Math.max(0, Number(row.PrepDuration ?? 0) || 0);

      // Waiting time: arrival → start. A line that never started is still
      // waiting, so "now" is used and it can legitimately turn amber/red.
      const waitMinutes = waitStartMs != null
        ? ((startedMs ?? nowMs) - waitStartMs) / 60000
        : null;
      const execMinutes = startedMs != null ? ((doneMs ?? nowMs) - startedMs) / 60000 : null;

      const waitRed = toDoRedMinutes > 0 && waitMinutes != null && waitMinutes >= toDoRedMinutes;
      const waitAmber = toDoAmberMinutes > 0 && waitMinutes != null && waitMinutes >= toDoAmberMinutes;
      const todoLevel = waitRed ? 'red' : waitAmber ? 'amber' : 'normal';

      const execRed = prepMinutes > 0 && execMinutes != null && execMinutes >= prepMinutes;
      const execAmber = prepMinutes > 0 && execMinutes != null && execMinutes >= (prepMinutes * inProAmberPercent) / 100;
      const progressLevel = execRed ? 'red' : execAmber ? 'amber' : 'normal';

      // "Completed" is per order, decided in the loop below; here the line
      // records whether it is still open, which is what the stuck counter needs.
      const previous = severityByOrder.get(key) ?? {
        todoLevel: 'normal',
        progressLevel: 'normal',
        openLines: 0,
      };
      previous.todoLevel = SEVERITY_RANK[todoLevel] > SEVERITY_RANK[previous.todoLevel] ? todoLevel : previous.todoLevel;
      previous.progressLevel = SEVERITY_RANK[progressLevel] > SEVERITY_RANK[previous.progressLevel] ? progressLevel : previous.progressLevel;
      if (normalizeKdsProStatus(row.ProStatus) !== 'D') previous.openLines += 1;
      severityByOrder.set(key, previous);
    }

    const severityOrders = [...severityByOrder.values()];
    const severityTotal = severityOrders.length;
    const finishedOrders = severityOrders.filter((order) => order.openLines === 0).length;
    // Percentages are a share of EVERY order in the selected range (the day the
    // user picked), not of the finished ones — so the four numbers add up to
    // "how much of that day's work went wrong".
    const percentOfTotal = (value) => (severityTotal > 0 ? Math.round((value / severityTotal) * 1000) / 10 : 0);

    // Per phase the two colours are MUTUALLY EXCLUSIVE: the card shows the
    // order's worst level in that phase, so an order that reached red appears
    // only in the red card. (An order can still be amber in To Do and red in
    // In Progress — those are two different cards, not a duplicate.)
    const severityBucket = (phase, level) => {
      const matched = severityOrders.filter((order) => order[phase] === level);
      const completed = matched.filter((order) => order.openLines === 0).length;
      return {
        completed,
        open: matched.length - completed,
        total: matched.length,
        percent: percentOfTotal(matched.length),
      };
    };

    const alertHistory = {
      totalOrders: severityTotal,
      completedOrders: finishedOrders,
      openOrders: severityTotal - finishedOrders,
      thresholds: {
        toDoAmberMinutes,
        toDoRedMinutes,
        inProgressAmberPercent: inProAmberPercent,
      },
      todo: {
        amber: severityBucket('todoLevel', 'amber'),
        red: severityBucket('todoLevel', 'red'),
      },
      inProgress: {
        amber: severityBucket('progressLevel', 'amber'),
        red: severityBucket('progressLevel', 'red'),
      },
    };

    const topItems = [...itemTotals.values()]
      .sort((left, right) => right.quantity - left.quantity || left.itemName.localeCompare(right.itemName))
      .slice(0, 8)
      .map((item) => ({
        itemCode: item.itemCode,
        itemName: item.itemName,
        quantity: Math.round(item.quantity * 100) / 100,
        orderCount: item.orderKeys.size,
      }));

    const totalItems = [...itemTotals.values()].reduce((sum, item) => sum + item.quantity, 0);
    const round1 = (value) => Math.round(value * 10) / 10;

    // Days that actually hold data for this station, newest first. The POS
    // clock can drift from the real date, so the app offers these as one-tap
    // selections in the date bar.
    const availableDates = [];
    try {
      const datesResult = await pool.request()
        .input('Type', sql.VarChar(2), requestedType)
        .query(`
          SELECT TOP (12) CONVERT(varchar(10), KBDate, 120) AS [Day], COUNT(*) AS Lines
          FROM dbo.Tbl_KOTBOTHeder WITH (NOLOCK)
          WHERE KBDate >= ${KDS_LEGACY_DATETIME_SQL}
            AND (@Type = '' OR LEFT(UPPER(LTRIM(RTRIM([Type]))), 1) = @Type)
          GROUP BY CONVERT(varchar(10), KBDate, 120)
          ORDER BY CONVERT(varchar(10), KBDate, 120) DESC
        `);
      for (const row of datesResult.recordset ?? []) {
        const day = String(row.Day ?? '').trim();
        if (DATE_KEY_PATTERN.test(day)) {
          availableDates.push({ date: day, lines: Math.max(0, Number(row.Lines ?? 0) || 0) });
        }
      }
    } catch (error) {
      console.log('[KDS] dashboard available dates query failed:', error?.message ?? error);
    }

    return res.json({
      ok: true,
      stationType: requestedType,
      source: strategy,
      from: includeAll ? null : fromDate,
      to: includeAll ? null : toDate,
      includeAll,
      date: businessDate,
      businessDate,
      generatedAt: new Date().toISOString(),
      totals: {
        orders: orders.size,
        items: Math.round(totalItems * 100) / 100,
        lines: rows.length,
      },
      statusCounts,
      alertHistory,
      modeCounts,
      otherModes: [...rawModeCounts.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, 10)
        .map(([mode, count]) => ({ mode, count })),
      averagePrepMinutes: prepMinutesSamples > 0 ? round1(prepMinutesTotal / prepMinutesSamples) : null,
      averagePrepOrderCount: prepMinutesSamples,
      averageItemPrepMinutes: itemPrepSamples > 0 ? round1(itemPrepMinutesTotal / itemPrepSamples) : null,
      topItems,
      hourlyOrders: hourly,
      availableDates,
    });
  } catch (error) {
    console.log('[KDS] dashboard aggregation error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

app.post('/api/kds/orders/item-status', async (req, res) => {
  let transaction;
  let transactionStarted = false;
  try {
    const orderNo = String(req.body?.orderNo ?? '').trim();
    const itemCode = String(req.body?.itemCode ?? '').trim();
    const type = String(req.body?.type ?? '').trim().toUpperCase().slice(0, 2);
    const tableNo = String(req.body?.tableNo ?? '').trim();
    const invoiceNo = String(req.body?.invoiceNo ?? '').trim();
    const proStatus = String(req.body?.status ?? '').trim().toUpperCase();

    if (!orderNo || !itemCode || !type || !['S', 'P', 'D'].includes(proStatus)) {
      return res.status(400).json({ ok: false, message: 'orderNo, itemCode, type, and status (S, P, or D) are required.' });
    }

    const pool = await poolPromise;
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    transactionStarted = true;

    const result = await transaction.request()
      .input('OrderNo', sql.VarChar(10), orderNo)
      .input('ItemCode', sql.VarChar(10), itemCode)
      .input('Type', sql.VarChar(2), type)
      .input('TableNo', sql.VarChar(15), tableNo)
      .input('InvoiceNo', sql.VarChar(10), invoiceNo)
      .input('ProStatus', sql.Char(1), proStatus)
      .query(`
        UPDATE dbo.Tbl_KOTBOTHeder
        SET
          ProStatus = @ProStatus,
          ProStarted = CASE
            WHEN @ProStatus = 'P' AND ISNULL(ProStatus, 'S') <> 'P' THEN GETDATE()
            ELSE ProStarted
          END,
          ProDone = CASE
            WHEN @ProStatus = 'D' AND ISNULL(ProStatus, 'S') <> 'D' THEN GETDATE()
            ELSE ProDone
          END,
          -- DATEDIFF returns int, so a legacy 1900-01-01 stamp would overflow
          -- it (~3.9 billion seconds) and fail the whole status change. Only a
          -- real timestamp is measured; the effective arrival falls back to the
          -- KBDate print stamp, and both are only used when they are real dates.
          PlacedToPickUpDuration = CASE
            WHEN @ProStatus = 'P' AND ISNULL(ProStatus, 'S') <> 'P'
              AND (CASE WHEN PlacedTime >= '20000101' THEN PlacedTime ELSE KBDate END) >= '20000101'
              THEN DATEDIFF(SECOND, CASE WHEN PlacedTime >= '20000101' THEN PlacedTime ELSE KBDate END, GETDATE()) / 60.0
            ELSE PlacedToPickUpDuration
          END,
          ProDuration = CASE
            WHEN @ProStatus = 'D' AND ISNULL(ProStatus, 'S') <> 'D'
              AND ProStarted >= '20000101'
              THEN DATEDIFF(SECOND, ProStarted, GETDATE()) / 60.0
            ELSE ProDuration
          END
        OUTPUT
          LTRIM(RTRIM(INSERTED.OrderNo)) AS OrderNo,
          LTRIM(RTRIM(INSERTED.ItemCode)) AS ItemCode,
          LTRIM(RTRIM(INSERTED.[Type])) AS KOTBOTType,
          LTRIM(RTRIM(INSERTED.TableNo)) AS TableNo,
          LTRIM(RTRIM(INSERTED.Invoiceno)) AS InvoiceNo,
          LTRIM(RTRIM(INSERTED.OrderMode)) AS OrderMode,
          LTRIM(RTRIM(INSERTED.Steward)) AS Steward,
          CAST(INSERTED.ItmQty AS float) AS ItmQty,
          LTRIM(RTRIM(INSERTED.ItmRmks)) AS ItmRmks,
          LTRIM(RTRIM(INSERTED.ProStatus)) AS ProStatus,
          LTRIM(RTRIM(DELETED.ProStatus)) AS PreviousStatus,
          INSERTED.ProStarted AS ProStarted,
          INSERTED.ProDone AS ProDone
        WHERE LTRIM(RTRIM(OrderNo)) = @OrderNo
          AND LTRIM(RTRIM(ItemCode)) = @ItemCode
          AND LTRIM(RTRIM([Type])) = @Type
          AND DocketPrinted = 'N'
          AND (@TableNo = '' OR LTRIM(RTRIM(TableNo)) = @TableNo)
          AND (@InvoiceNo = '' OR LTRIM(RTRIM(Invoiceno)) = @InvoiceNo)
      `);

    const changedRows = result.recordset ?? [];
    if (changedRows.length === 0) {
      await transaction.rollback();
      transactionStarted = false;
      return res.status(404).json({ ok: false, message: 'The active KOT/BOT item was not found.' });
    }

    const previousChanged = changedRows.some((row) => normalizeKdsProStatus(row.PreviousStatus) !== proStatus);
    let notification = null;

    // A KDS P/D drag is an operational event. After the status update succeeds,
    // it is routed once to this order's assigned steward device only.
    if (previousChanged && (proStatus === 'P' || proStatus === 'D')) {
      const menuResult = await transaction.request()
        .input('MenuItmId', sql.VarChar(10), itemCode)
        .query(`
          SELECT TOP (1) LTRIM(RTRIM(MenuItmDes)) AS MenuItmDes
          FROM dbo.Tbl_MenuItems WITH (NOLOCK)
          WHERE LTRIM(RTRIM(MenuItmId)) = @MenuItmId
        `);
      const first = changedRows[0];
      const itemName = String(menuResult.recordset?.[0]?.MenuItmDes ?? itemCode).trim() || itemCode;
      const statusTitle = proStatus === 'P' ? 'ITEM IN PROGRESS' : 'ITEM READY';
      const statusText = proStatus === 'P' ? 'is now in progress' : 'is ready';
      const message = `${itemName} ${statusText}. Order ${String(first.OrderNo ?? orderNo).trim()}.`;
      // Warkstation is the registered mobile Device ID. It is linked to the
      // currently authenticated person through Tbl_Warkstation.UserID. Target
      // this order's steward only — never broadcast their KDS update to every
      // handset.
      const stewardId = String(first.Steward ?? '').trim();
      let targetDeviceId = '';
      if (stewardId) {
        const workstationResult = await transaction.request()
          .input('Steward', sql.VarChar(10), stewardId)
          .query(`
            SELECT TOP (1) LTRIM(RTRIM(Warkstation)) AS TargetDeviceId
            FROM dbo.Tbl_Warkstation WITH (UPDLOCK, HOLDLOCK)
            WHERE LTRIM(RTRIM(ISNULL(UserID, ''))) = @Steward
              AND ISNULL(IsApproved, 0) = 1
            ORDER BY Warkstation ASC
          `);
        targetDeviceId = String(workstationResult.recordset?.[0]?.TargetDeviceId ?? '').trim();
      }

      // A steward may not currently be signed in on an approved device. In that
      // case the KDS update is still committed, but no unrelated device gets a
      // broadcast notification.
      if (targetDeviceId) {
        const notificationResult = await transaction.request()
          .input('TargetDeviceId', sql.NVarChar(128), targetDeviceId)
          .input('NotificationType', sql.NVarChar(40), 'OP')
          .input('NotificationKind', sql.NVarChar(50), 'kds-status-update')
          .input('StatusCode', sql.NVarChar(10), proStatus)
          .input('Title', sql.NVarChar(160), statusTitle)
          .input('Message', sql.NVarChar(500), message)
          .input('TableNo', sql.NVarChar(50), String(first.TableNo ?? tableNo).trim() || null)
          .input('InvoiceNo', sql.NVarChar(50), String(first.InvoiceNo ?? invoiceNo).trim() || null)
          .input('ItemCode', sql.NVarChar(50), String(first.ItemCode ?? itemCode).trim())
          .query(`
            INSERT INTO dbo.Tbl_AppNotifications
              (TargetDeviceId, NotificationType, NotificationKind, StatusCode, Title, Message, TableNo, InvoiceNo, ItemCode, ExpiresAt)
            OUTPUT INSERTED.NotificationId, INSERTED.CreatedAt
            VALUES
              (@TargetDeviceId, @NotificationType, @NotificationKind, @StatusCode, @Title, @Message, @TableNo, @InvoiceNo, @ItemCode, DATEADD(DAY, 1, SYSDATETIME()))
          `);
        notification = notificationResult.recordset?.[0] ?? null;
        await transaction.request()
          .input('NotificationId', sql.BigInt, notification.NotificationId)
          .input('ItemCode', sql.NVarChar(50), String(first.ItemCode ?? itemCode).trim())
          .input('ItemName', sql.NVarChar(160), itemName)
          .input('Quantity', sql.Float, Number(first.ItmQty ?? 0) || null)
          .input('ItemRemarks', sql.NVarChar(1500), String(first.ItmRmks ?? '').trim() || null)
          .input('ItemType', sql.NVarChar(10), String(first.KOTBOTType ?? type).trim() || null)
          .query(`
            INSERT INTO dbo.Tbl_AppNotificationItems
              (NotificationId, ItemCode, ItemName, Quantity, ItemRemarks, ItemType)
            VALUES (@NotificationId, @ItemCode, @ItemName, @Quantity, @ItemRemarks, @ItemType)
          `);
      }
    }

    await transaction.commit();
    transactionStarted = false;
    return res.json({
      ok: true,
      status: normalizeKdsProStatus(changedRows[0].ProStatus),
      affectedRows: changedRows.length,
      notification,
    });
  } catch (error) {
    if (transactionStarted && transaction) {
      try { await transaction.rollback(); } catch (_) {}
    }
    console.log('[KDS] update KOT/BOT status error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// Bulk KDS controls change every active line belonging to one order.  Keeping
// this as a transaction means an order cannot be left half Preparing/Ready.
app.post('/api/kds/orders/bulk-status', async (req, res) => {
  let transaction;
  let transactionStarted = false;
  try {
    const orderNo = String(req.body?.orderNo ?? '').trim();
    const tableNo = String(req.body?.tableNo ?? '').trim();
    const invoiceNo = String(req.body?.invoiceNo ?? '').trim();
    const proStatus = String(req.body?.status ?? '').trim().toUpperCase();

    if (!orderNo || !['P', 'D'].includes(proStatus)) {
      return res.status(400).json({ ok: false, message: 'orderNo and status (P or D) are required.' });
    }

    const pool = await poolPromise;
    transaction = new sql.Transaction(pool);
    await transaction.begin();
    transactionStarted = true;

    const result = await transaction.request()
      .input('OrderNo', sql.VarChar(10), orderNo)
      .input('TableNo', sql.VarChar(15), tableNo)
      .input('InvoiceNo', sql.VarChar(10), invoiceNo)
      .input('ProStatus', sql.Char(1), proStatus)
      .query(`
        UPDATE dbo.Tbl_KOTBOTHeder
        SET
          ProStatus = @ProStatus,
          ProStarted = CASE
            WHEN @ProStatus = 'P' AND ISNULL(ProStatus, 'S') <> 'P' THEN GETDATE()
            ELSE ProStarted
          END,
          ProDone = CASE
            WHEN @ProStatus = 'D' AND ISNULL(ProStatus, 'S') <> 'D' THEN GETDATE()
            ELSE ProDone
          END,
          -- DATEDIFF returns int, so a legacy 1900-01-01 stamp would overflow
          -- it (~3.9 billion seconds) and fail the whole status change. Only a
          -- real timestamp is measured; the effective arrival falls back to the
          -- KBDate print stamp, and both are only used when they are real dates.
          PlacedToPickUpDuration = CASE
            WHEN @ProStatus = 'P' AND ISNULL(ProStatus, 'S') <> 'P'
              AND (CASE WHEN PlacedTime >= '20000101' THEN PlacedTime ELSE KBDate END) >= '20000101'
              THEN DATEDIFF(SECOND, CASE WHEN PlacedTime >= '20000101' THEN PlacedTime ELSE KBDate END, GETDATE()) / 60.0
            ELSE PlacedToPickUpDuration
          END,
          ProDuration = CASE
            WHEN @ProStatus = 'D' AND ISNULL(ProStatus, 'S') <> 'D'
              AND ProStarted >= '20000101'
              THEN DATEDIFF(SECOND, ProStarted, GETDATE()) / 60.0
            ELSE ProDuration
          END
        OUTPUT
          LTRIM(RTRIM(INSERTED.OrderNo)) AS OrderNo,
          LTRIM(RTRIM(INSERTED.ItemCode)) AS ItemCode,
          LTRIM(RTRIM(INSERTED.[Type])) AS KOTBOTType,
          LTRIM(RTRIM(INSERTED.TableNo)) AS TableNo,
          LTRIM(RTRIM(INSERTED.Invoiceno)) AS InvoiceNo,
          LTRIM(RTRIM(INSERTED.OrderMode)) AS OrderMode,
          LTRIM(RTRIM(INSERTED.Steward)) AS Steward,
          CAST(INSERTED.ItmQty AS float) AS ItmQty,
          LTRIM(RTRIM(INSERTED.ItmRmks)) AS ItmRmks,
          LTRIM(RTRIM(INSERTED.ProStatus)) AS ProStatus,
          LTRIM(RTRIM(DELETED.ProStatus)) AS PreviousStatus,
          INSERTED.ProStarted AS ProStarted,
          INSERTED.ProDone AS ProDone
        WHERE LTRIM(RTRIM(OrderNo)) = @OrderNo
          AND DocketPrinted = 'N'
          AND (@TableNo = '' OR LTRIM(RTRIM(TableNo)) = @TableNo)
          AND (@InvoiceNo = '' OR LTRIM(RTRIM(Invoiceno)) = @InvoiceNo)
      `);

    const affectedRows = result.recordset ?? [];
    if (affectedRows.length === 0) {
      await transaction.rollback();
      transactionStarted = false;
      return res.status(404).json({ ok: false, message: 'The active KOT/BOT order was not found.' });
    }

    const changedRows = affectedRows.filter((row) => normalizeKdsProStatus(row.PreviousStatus) !== proStatus);
    const notifications = [];

    // Only a real state transition deserves a steward alert.  Rows are grouped
    // by Steward as an order can theoretically contain separate KOT/BOT owners.
    if (changedRows.length > 0) {
      const menuNames = new Map();
      const itemCodes = [...new Set(changedRows.map((row) => String(row.ItemCode ?? '').trim()).filter(Boolean))];
      if (itemCodes.length > 0) {
        const menuRequest = transaction.request();
        itemCodes.forEach((code, index) => menuRequest.input(`ItemCode${index}`, sql.VarChar(10), code));
        const menuResult = await menuRequest.query(`
          SELECT LTRIM(RTRIM(MenuItmId)) AS ItemCode, LTRIM(RTRIM(MenuItmDes)) AS ItemName
          FROM dbo.Tbl_MenuItems WITH (NOLOCK)
          WHERE LTRIM(RTRIM(MenuItmId)) IN (${itemCodes.map((_, index) => `@ItemCode${index}`).join(', ')})
        `);
        (menuResult.recordset ?? []).forEach((row) => {
          menuNames.set(String(row.ItemCode ?? '').trim(), String(row.ItemName ?? '').trim());
        });
      }

      const rowsBySteward = new Map();
      changedRows.forEach((row) => {
        const stewardId = String(row.Steward ?? '').trim();
        if (!stewardId) return;
        const bucket = rowsBySteward.get(stewardId) ?? [];
        bucket.push(row);
        rowsBySteward.set(stewardId, bucket);
      });

      for (const [stewardId, stewardRows] of rowsBySteward) {
        const workstationResult = await transaction.request()
          .input('Steward', sql.VarChar(10), stewardId)
          .query(`
            SELECT TOP (1) LTRIM(RTRIM(Warkstation)) AS TargetDeviceId
            FROM dbo.Tbl_Warkstation WITH (UPDLOCK, HOLDLOCK)
            WHERE LTRIM(RTRIM(ISNULL(UserID, ''))) = @Steward
              AND ISNULL(IsApproved, 0) = 1
            ORDER BY Warkstation ASC
          `);
        const targetDeviceId = String(workstationResult.recordset?.[0]?.TargetDeviceId ?? '').trim();
        if (!targetDeviceId) continue;

        const first = stewardRows[0];
        const itemCount = stewardRows.length;
        const statusTitle = proStatus === 'P' ? 'ORDER IN PROGRESS' : 'ORDER READY';
        const statusText = proStatus === 'P' ? 'is now in progress' : 'is ready';
        const message = `${itemCount} item${itemCount === 1 ? '' : 's'} ${statusText}. Order ${String(first.OrderNo ?? orderNo).trim()}.`;
        const notificationResult = await transaction.request()
          .input('TargetDeviceId', sql.NVarChar(128), targetDeviceId)
          .input('NotificationType', sql.NVarChar(40), 'OP')
          .input('NotificationKind', sql.NVarChar(50), 'kds-order-status-update')
          .input('StatusCode', sql.NVarChar(10), proStatus)
          .input('Title', sql.NVarChar(160), statusTitle)
          .input('Message', sql.NVarChar(500), message)
          .input('TableNo', sql.NVarChar(50), String(first.TableNo ?? tableNo).trim() || null)
          .input('InvoiceNo', sql.NVarChar(50), String(first.InvoiceNo ?? invoiceNo).trim() || null)
          .input('ItemCode', sql.NVarChar(50), itemCount === 1 ? String(first.ItemCode ?? '').trim() : 'MULTIPLE')
          .query(`
            INSERT INTO dbo.Tbl_AppNotifications
              (TargetDeviceId, NotificationType, NotificationKind, StatusCode, Title, Message, TableNo, InvoiceNo, ItemCode, ExpiresAt)
            OUTPUT INSERTED.NotificationId, INSERTED.CreatedAt
            VALUES
              (@TargetDeviceId, @NotificationType, @NotificationKind, @StatusCode, @Title, @Message, @TableNo, @InvoiceNo, @ItemCode, DATEADD(DAY, 1, SYSDATETIME()))
          `);
        const notification = notificationResult.recordset?.[0];
        if (!notification?.NotificationId) continue;

        for (const row of stewardRows) {
          const code = String(row.ItemCode ?? '').trim();
          const itemName = menuNames.get(code) || code;
          await transaction.request()
            .input('NotificationId', sql.BigInt, notification.NotificationId)
            .input('ItemCode', sql.NVarChar(50), code)
            .input('ItemName', sql.NVarChar(160), itemName)
            .input('Quantity', sql.Float, Number(row.ItmQty ?? 0) || null)
            .input('ItemRemarks', sql.NVarChar(1500), String(row.ItmRmks ?? '').trim() || null)
            .input('ItemType', sql.NVarChar(10), String(row.KOTBOTType ?? '').trim() || null)
            .query(`
              INSERT INTO dbo.Tbl_AppNotificationItems
                (NotificationId, ItemCode, ItemName, Quantity, ItemRemarks, ItemType)
              VALUES (@NotificationId, @ItemCode, @ItemName, @Quantity, @ItemRemarks, @ItemType)
            `);
        }
        notifications.push(notification);
      }
    }

    await transaction.commit();
    transactionStarted = false;
    return res.json({
      ok: true,
      status: proStatus,
      affectedRows: affectedRows.length,
      changedRows: changedRows.length,
      notifications,
    });
  } catch (error) {
    if (transactionStarted && transaction) {
      try { await transaction.rollback(); } catch (_) {}
    }
    console.log('[KDS] bulk update KOT/BOT status error', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

process.on('SIGINT', async () => {
  try {
    await sql.close();
    console.log('MSSQL pool closed (SIGINT)');
    process.exit(0);
  } catch (err) {
    console.error('Error closing MSSQL pool', err);
    process.exit(1);
  }
});

process.on('SIGTERM', async () => {
  try {
    await sql.close();
    console.log('MSSQL pool closed (SIGTERM)');
    process.exit(0);
  } catch (err) {
    console.error('Error closing MSSQL pool', err);
    process.exit(1);
  }
});

const pickString = (value, maxLength = 50) => {
  if (value === null || value === undefined) return '';
  return String(value).trim().substring(0, maxLength);
};

const pickNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const getBearerUserId = (req, fallbackUserId = 'SYSTEM') => {
  return getBearerUserInfo(req, fallbackUserId).userId;
};

const getBearerUserInfo = (req, fallbackUserId = 'SYSTEM') => {
  const fallback = pickString(fallbackUserId, 50) || 'SYSTEM';
  try {
    const authHeader = (req.get && req.get('authorization')) || req.headers.authorization || '';
    if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const decoded = jwt.verify(token, JWT_SECRET_KEY);
      if (decoded && typeof decoded === 'object') {
        const userId    = pickString(decoded.userId,   50) || fallback;
        const loginName = pickString(decoded.username, 50) || userId;
        return { userId, loginName, authenticated: true };
      }
    }
  } catch (error) {
    console.warn('Bearer token verification failed:', error && error.message ? error.message : error);
  }
  return { userId: fallback, loginName: fallback, authenticated: false };
};

const getSqlErrorNumber = (error) => {
  return error?.number
    ?? error?.originalError?.info?.number
    ?? error?.originalError?.number
    ?? error?.precedingErrors?.[0]?.number
    ?? null;
};

const sendSqlError = (res, error, fallbackMessage, validationStatus = 400) => {
  console.error('[Order operation failed]', error);
  const number = getSqlErrorNumber(error);
  const message = error?.message || fallbackMessage;
  if (number === 50017 || number === 50018 || number === 50019 || number === 50010 || number === 50011 || number === 50012 || number === 50013 || number === 50014 || number === 50015 || number === 50016) {
    return res.status(validationStatus).json({ ok: false, message, errorNumber: number });
  }
  return res.status(500).json({ ok: false, message, errorNumber: number });
};

const normalizeVaccantStatus = (status) => {
  const normalized = String(status ?? '').trim().toUpperCase();
  if (normalized === 'Y' || normalized === 'N') return normalized;
  return null;
};

const setTableVaccantState = async (context, tableId, status) => {
  const normalizedTableId = pickString(tableId, 50);
  const normalizedStatus = normalizeVaccantStatus(status);

  if (!normalizedTableId) {
    throw new Error('tableId is required.');
  }
  if (!normalizedStatus) {
    throw new Error("status must be either 'Y' or 'N'.");
  }

  const request = context && typeof context.request === 'function'
    ? context.request()
    : new sql.Request(context);

  request.input('TableId', sql.NVarChar(50), normalizedTableId);
  request.input('Vaccant', sql.Char(1), normalizedStatus);

  const result = await request.query(`
    UPDATE dbo.Tbl_Tables
    SET Vaccant = @Vaccant
    WHERE RTRIM(LTRIM(CAST(TableNo AS NVARCHAR(50)))) = RTRIM(LTRIM(@TableId))
  `);

  if (!result.rowsAffected || !result.rowsAffected[0]) {
    throw new Error(`No table found for tableId '${normalizedTableId}'.`);
  }

  return { tableId: normalizedTableId, status: normalizedStatus };
};

const SQL_SRI_LANKA_NOW = 'DATEADD(MINUTE, 330, GETUTCDATE())';

const confirmCartHandler = async (req, res) => {
  try {
    const pool = await poolPromise;
    const body = Array.isArray(req.body) ? { items: req.body } : (req.body || {});
    const inputItems = Array.isArray(body.items) ? body.items : [];
    let comboOrder;
    try { comboOrder = comboOrders.prepareComboOrder(inputItems); }
    catch (error) { return res.status(400).json({ ok: false, message: error.message }); }
    const items = comboOrder.flat;
    let hasOpenItems;
    try { hasOpenItems = await openItems.validate(pool,sql,inputItems); }
    catch(error) { return res.status(400).json({ok:false,message:error.message}); }
    if(hasOpenItems) {
      const schema=await pool.request().query("SELECT COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItm') AS O,COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItemDes') AS D");
      if(!schema.recordset?.[0]?.O||!schema.recordset?.[0]?.D)return res.status(409).json({ok:false,message:'Run backend/migrations/20261117_open_items.sql first.'});
    }

    const comboCodes = new Set(comboOrder.groups.flatMap(g => g.rows.map(x => x.menuItemCode)));
    if (comboOrder.groups.length) {
      // The legacy add-more/billing APIs operate on item-code aggregates. Do not let
      // them overwrite a confirmed combo invoice until their POS contract is upgraded.
      if (body.existingInvoiceNo || body.invoiceNo || body.InvoiceNo) return res.status(409).json({ ok: false, message: 'Combo groups currently require a new order; add-more to an existing bill is not supported yet.' });
      const schema = await pool.request().query(`SELECT COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboProNo') AS C, COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','PlateNo') AS P, COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboRmks') AS R`);
      const ready = schema.recordset?.[0];
      if (!ready?.C || !ready?.P || !ready?.R) return res.status(409).json({ ok: false, message: 'Run backend/migrations/20261117_combo_groups.sql before confirming combos.' });
      const ordinaryCodes = inputItems.filter(x => !x.setMenu && !(x.comboSelections?.length)).map(x => String(x.menuItemCode ?? x.ItemCode ?? x.itemCode ?? '').trim());
      if (ordinaryCodes.some(code => comboCodes.has(code))) return res.status(400).json({ ok:false, message:'An item cannot be both a standalone row and a combo component in the same order yet.' });
    }

    if (items.length === 0) {
      return res.status(400).json({ ok: false, message: 'No items to confirm' });
    }

    // Normalize orderType — frontend may send DINING/DI/TA/Take Away
    const rawOrderType = pickString(body.orderType ?? body.OrderType ?? "", 10);
    const orderTypeVal = (rawOrderType === "TA" || rawOrderType === "Take Away" || rawOrderType === "TAKEAWAY") ? "TA" : "DI";
    let tableNo = pickString(body.tableNo ?? body.TableNo ?? body.TabelNo ?? body.tableName ?? body.TableName, 50);
    const tableGrpId = pickString(body.tableGrpId ?? body.TableGrpID ?? body.TableGrpID ?? body.TabelGrpID ?? body.tableGroupId, 50);
    const { userId, loginName: userFullName } = getBearerUserInfo(req, body.userId ?? body.UserID ?? 'SYSTEM');
    let lPax = pickNumber(body.lPax ?? body.LPax ?? 0, 0);
    let fPax = pickNumber(body.fPax ?? body.FPax ?? 0, 0);

    // ── Customer info (TA orders) ──────────────────────────────────────────────
    const customerDetails = body.customerDetails ?? null;
    const cusRegTel = String(customerDetails?.regTel ?? customerDetails?.regTelNo ?? '').trim().substring(0, 15);
    const cusNameRaw = String(customerDetails?.cusName ?? '').trim().substring(0, 200);

    // CusCode lookup — find existing code from Tbl_CustomerMaster by phone.
    // If phone is missing/N/A we still send a space so the DB column is never NULL.
    let cusCusCode = ' ';
    if (cusRegTel && cusRegTel !== 'N/A' && cusRegTel !== '') {
      try {
        const cusLookup = await pool.request()
          .input('RegTel', sql.Char(15), cusRegTel)
          .query(`SELECT TOP 1 CusCode FROM Tbl_CustomerMaster WHERE LTRIM(RTRIM(RegTel)) = LTRIM(RTRIM(@RegTel))`);
        if (cusLookup.recordset.length > 0) {
          cusCusCode = String(cusLookup.recordset[0].CusCode).trim() || ' ';
        }
      } catch (_) {
        // lookup failure — fall back to space, order still goes through
      }
    }

    let invoiceNo = pickString(body.existingInvoiceNo ?? body.invoiceNo ?? body.InvoiceNo, 50);
    if ((body.mode && !['new','add-more'].includes(body.mode)) ||
        (!body.mode && body.forceNewInvoice === false && !invoiceNo) ||
        (body.mode === 'new' && body.forceNewInvoice === false)) {
      return res.status(409).json({ok:false,message:'Order action is unclear. Reopen the bill and try Add More again. No new number was allocated.'});
    }
    const isAddMore = body.mode === 'add-more';
    let isCustomTable = body.customTable === true || body.customTable === '1' || body.customTable === 'true';
    if(isCustomTable && (orderTypeVal !== 'DI' || !tableNo)) return res.status(400).json({ok:false,message:'A custom table name and Dining order type are required.'});
    const invoiceLessPosAddMore = isAddMore && !invoiceNo;
    if (isAddMore && (!tableNo || body.forceNewInvoice === true)) return res.status(409).json({ok:false,message:'Reopen the existing bill before adding items.'});


    // forceNewInvoice: true means the frontend explicitly wants a brand-new
    // invoice (e.g. first order after app restart, table cleared). Honour it
    // by treating invoiceNo as empty so the server generates a fresh one and
    // does NOT reuse any stale unpaid invoice for this table.
    const forceNewInvoice = Boolean(body.forceNewInvoice);
    if (forceNewInvoice) {
      invoiceNo = '';
    }

    if (orderTypeVal === 'TA' && !invoiceNo && !isAddMore) {
      const serialResult = await pool.request().query("SELECT SeriNo FROM Tbl_Serials WHERE SeriCode = 'TA'");
      if (serialResult.recordset.length > 0) {
        const currentSerial = parseInt(serialResult.recordset[0].SeriNo);
        tableNo = `TA-${currentSerial}`;
        await pool.request().query(`UPDATE Tbl_Serials SET SeriNo = ${currentSerial + 1} WHERE SeriCode = 'TA'`);
      }
    }

    if (!tableNo) {
      return res.status(400).json({ ok: false, message: 'TableNo is required' });
    }


    const normalizedItemsMap = new Map();
    for (const rawItem of items) {
      const itemCode = pickString(rawItem.menuItemCode ?? rawItem.ItemCode ?? rawItem.itemCode, 50);
      const qty = pickNumber(rawItem.quantity ?? rawItem.QTY ?? 0, 0);
      const salesPrice = pickNumber(rawItem.salesPrice ?? rawItem.SalesPrice ?? rawItem.price ?? 0, 0);
      const itemRemarks = pickString(rawItem.itemRemarks ?? rawItem.ItemRemarks ?? '', 500);
      const openItm=rawItem.openItm==='Y'?'Y':'N';
      const openItemDes=openItm==='Y'?String(rawItem.openItemDes??'').trim():'';

      if (!itemCode) return res.status(400).json({ ok: false, message: 'ItemCode is required' });
      if (qty <= 0) return res.status(400).json({ ok: false, message: 'Quantity must be > 0' });

      const current = normalizedItemsMap.get(itemCode);
      if (current) {
        if((openItm==='Y'||current.OpenItm==='Y') && (current.OpenItm!==openItm||current.OpenItemDes!==openItemDes||current.SalesPrice!==salesPrice))return res.status(400).json({ok:false,message:'Only one name/price variant per open-item code is supported.'});
        if (comboOrder.groups.length && Math.abs(current.SalesPrice - salesPrice) > 0.005) return res.status(400).json({ ok:false, message:'Conflicting prices for the same item code' });
        current.QTY += qty;
        current.SalesPrice = salesPrice;
        current.ItemRemarks = itemRemarks;
      } else {
        normalizedItemsMap.set(itemCode, { ItemCode: itemCode, QTY: qty, SalesPrice: salesPrice, ItemRemarks: itemRemarks, OpenItm:openItm, OpenItemDes:openItemDes });
      }
    }

    const normalizedItems = [...normalizedItemsMap.values()];
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      // Resolve named Dining orders against the master inside the same transaction.
      // Define Table names intentionally have no master row; never UPDATE a phantom row.
      if (orderTypeVal === 'DI' && tableNo) {
        const master = await new sql.Request(transaction)
          .input('name',sql.NVarChar(50),tableNo).query(`
            SELECT TOP 1 TableNo FROM dbo.Tbl_Tables WITH(UPDLOCK,HOLDLOCK)
            WHERE LTRIM(RTRIM(TableNo))=@name`);
        const registeredTable = master.recordset.length > 0;
        if (registeredTable && isCustomTable) {
          const error=new Error('This custom name belongs to a registered table. Select that table or use another name.');
          error.number=50017;throw error;
        }
        isCustomTable = !registeredTable;
        console.log('[Confirm table resolution]', { tableNo, registeredTable, isCustomTable, isAddMore });
      }
      if(isCustomTable && !isAddMore) {
        // A custom order must not occupy or merge into a registered/active table.
        const collision=await new sql.Request(transaction).input('name',sql.NVarChar(50),tableNo).query(`
          SELECT TOP 1 TableNo AS Name FROM dbo.Tbl_Tables WITH(UPDLOCK,HOLDLOCK)
          WHERE LTRIM(RTRIM(TableNo))=@name
          UNION ALL
          SELECT TOP 1 TableNo FROM dbo.Tbl_HoldUps WITH(UPDLOCK,HOLDLOCK)
          WHERE LTRIM(RTRIM(TableNo))=@name AND ISNULL(CANCEL,0)=0
          UNION ALL
          SELECT TOP 1 TabelNo FROM dbo.Tbl_HoldUpsCloud WITH(UPDLOCK,HOLDLOCK)
          WHERE LTRIM(RTRIM(TabelNo))=@name AND (IsPaid=0 OR IsPaid IS NULL)`);
        if(collision.recordset.length){const error=new Error('This name belongs to an existing table or open bill. Choose another name or reopen that bill.');error.number=50017;throw error;}
      }
      const posBaseline = new Map();
      if (invoiceLessPosAddMore) {
        const posted = await new sql.Request(transaction).input('table',sql.NVarChar(50),tableNo).query(`
          SELECT ItemCode, Qty, SalesPrice, CloudInvNo FROM dbo.Tbl_HoldUps WITH(UPDLOCK,HOLDLOCK)
          WHERE LTRIM(RTRIM(TableNo))=@table AND ISNULL(CANCEL,0)=0`);
        if (!posted.recordset?.length || posted.recordset.some(row=>String(row.CloudInvNo??'').trim())) {
          const error=new Error('The existing POS bill changed or closed. Reopen it before adding items.');error.number=50017;throw error;
        }
        for (const row of posted.recordset) {
          const code=String(row.ItemCode??'').trim();
          const list=posBaseline.get(code)||[];list.push(row);posBaseline.set(code,list);
        }
        const cloudRefs=await new sql.Request(transaction).input('table',sql.NVarChar(50),tableNo).query(`
          SELECT InvoiceNo FROM dbo.Tbl_HoldUpsCloud WITH(UPDLOCK,HOLDLOCK)
          WHERE LTRIM(RTRIM(TabelNo))=@table AND (IsPaid=0 OR IsPaid IS NULL)`);
        if(cloudRefs.recordset.some(row=>String(row.InvoiceNo??'').trim())) {
          const error=new Error('This table has a different cloud bill. Reopen it before adding items.');error.number=50017;throw error;
        }
        const protectedItems=await new sql.Request(transaction).input('table',sql.NVarChar(50),tableNo).query(`
          SELECT TOP 1 h.ItemCode FROM dbo.Tbl_HoldUps h WITH(UPDLOCK,HOLDLOCK)
          INNER JOIN dbo.Tbl_MenuItems m ON m.MenuItmId=h.ItemCode
          WHERE LTRIM(RTRIM(h.TableNo))=@table AND ISNULL(h.CANCEL,0)=0
          AND (ISNULL(m.SetMenu,0)=1 OR ISNULL(m.ComboItem,0)=1 OR ISNULL(m.AskForPrice,0)=1)`);
        if(protectedItems.recordset.length && normalizedItems.some(item=>posBaseline.has(item.ItemCode))) {
          const error=new Error('This POS bill contains protected items. Add a different item code only.');error.number=50017;throw error;
        }
        // Blank invoice is represented by one space for NOT NULL legacy columns.
        // This is not a generated invoice and is never used to allocate a TA number.
        invoiceNo=' ';
      }

      if (invoiceNo && !forceNewInvoice && !invoiceLessPosAddMore) {
        try { await openItems.validateAddMore(transaction,sql,invoiceNo,tableNo,items); }
        catch (error) {
          // Preserve actionable business validation without relabelling database failures.
          if (!getSqlErrorNumber(error) && !error.code) error.number = 50017;
          throw error;
        }
      }
      if(hasOpenItems)await openItems.validate(transaction,sql,inputItems);
      let componentContext;
      if (comboOrder.groups.length) {
        const authenticatedUser = getBearerUserInfo(req, '');
        if (!authenticatedUser.authenticated) throw new Error('Please sign in again before confirming a set menu.');
        await comboOrders.validateCatalog(transaction,sql,comboOrder.groups);
        componentContext = await comboOrders.loadComponentContext(transaction,sql,comboOrder.groups,authenticatedUser.userId);
      }


      // Only look up an existing unpaid invoice when the frontend explicitly
      // passed one via existingInvoiceNo (add-more flow). For brand-new orders
      // (forceNewInvoice === true OR no existingInvoiceNo provided) we must
      // NOT reuse a stale invoice — doing so causes the PK violation because
      // the old invoice already has this item inserted.
      const hasExplicitInvoice = Boolean(body.existingInvoiceNo ?? body.invoiceNo ?? body.InvoiceNo);
      if (!invoiceNo && !forceNewInvoice && hasExplicitInvoice) {
        const activeInvoiceReq = new sql.Request(transaction);
        activeInvoiceReq.input('TabelNo', sql.NVarChar(50), tableNo);
        const activeInvoiceResult = await activeInvoiceReq.query(`
          SELECT TOP 1 InvoiceNo
          FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
          WHERE TabelNo = @TabelNo AND (IsPaid = 0 OR IsPaid IS NULL)
          ORDER BY TxnDateTime DESC
        `);

        invoiceNo = pickString(activeInvoiceResult.recordset?.[0]?.InvoiceNo, 50);
      }

      if (invoiceNo && (lPax <= 0 || fPax <= 0)) {
        const paxReq = new sql.Request(transaction);
        paxReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
        paxReq.input('TabelNo', sql.NVarChar(50), tableNo);
        const paxResult = await paxReq.query(`
          SELECT TOP 1 LPax, FPax
          FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK)
          WHERE InvoiceNo = @InvoiceNo
            AND TabelNo = @TabelNo
            AND (IsPaid = 0 OR IsPaid IS NULL)
            AND (ISNULL(LPax, 0) > 0 OR ISNULL(FPax, 0) > 0)
          ORDER BY TxnDateTime DESC
        `);
        const existingPax = paxResult.recordset?.[0];
        if (existingPax) {
          if (lPax <= 0) lPax = pickNumber(existingPax.LPax, 0);
          if (fPax <= 0) fPax = pickNumber(existingPax.FPax, 0);
        }
      }

      if (!invoiceNo && !isAddMore) {
        const sriLankaNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
        const datePart = sriLankaNow.toISOString().slice(0, 10).replace(/-/g, '');

        const seqResult = await new sql.Request(transaction).query(`
          UPDATE dbo.Tbl_Serials
          SET SeriNo = CASE WHEN SeriDate = CAST(DATEADD(MINUTE, 330, GETUTCDATE()) AS DATE) THEN CAST(CAST(SeriNo AS INT) + 1 AS CHAR(10)) ELSE '1' END,
              SeriDate = CAST(DATEADD(MINUTE, 330, GETUTCDATE()) AS DATE)
          OUTPUT CAST(INSERTED.SeriNo AS INT) AS SeriNo
          WHERE SeriCode = 'INV'
        `);

        if (!seqResult.recordset || seqResult.recordset.length === 0) {
          throw new Error("No 'INV' row found in Tbl_Serials. Please ensure SeriCode='INV' exists.");
        }
        const seq = Number(seqResult.recordset[0].SeriNo);
        invoiceNo = `INV-${datePart}-${String(seq).padStart(3, '0')}`;
      }

      // ─── FIX: For TA orders, TableGrpID must be space " " ──────────────────
      let resolvedTableGrpId;
      if (orderTypeVal === 'TA' || isCustomTable) {
        resolvedTableGrpId = " ";  // TA orders → space, never null
      } else {
        resolvedTableGrpId = tableGrpId;
        try {
          const tblGrpReq = new sql.Request(transaction);
          tblGrpReq.input('TableNo', sql.NVarChar(50), tableNo);
          const tblGrpResult = await tblGrpReq.query('SELECT TableGroup FROM dbo.Tbl_Tables WHERE TableNo = @TableNo');
          if (tblGrpResult.recordset.length > 0 && tblGrpResult.recordset[0].TableGroup != null) {
            resolvedTableGrpId = pickString(tblGrpResult.recordset[0].TableGroup, 50);
          }
        } catch (_) {}
      }

      for (const item of normalizedItems) {
        const lookupReq = new sql.Request(transaction);
        lookupReq.input('TabelNo', sql.NVarChar(50), tableNo);
        lookupReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
        lookupReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);

        const existing = await lookupReq.query(`
          SELECT QTY FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
          WHERE TabelNo = @TabelNo AND InvoiceNo = @InvoiceNo AND ItemCode = @ItemCode AND (IsPaid = 0 OR IsPaid IS NULL)
        `);

        const baselineRows = posBaseline.get(item.ItemCode) || [];
        if (invoiceLessPosAddMore && baselineRows.some(row=>Math.abs(Number(row.SalesPrice)-item.SalesPrice)>0.005)) {
          const error=new Error('The POS item price changed. Reopen the bill.');error.number=50017;throw error;
        }
        const postedQty = baselineRows.reduce((sum,row)=>sum+Number(row.Qty),0);
        const existingQty = Number(existing.recordset?.[0]?.QTY ?? postedQty);
        const rowExists = (existing.recordset?.length ?? 0) > 0;

        if (rowExists) {
          const updateReq = new sql.Request(transaction);
          updateReq.input('TabelNo', sql.NVarChar(50), tableNo);
          updateReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
          updateReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
          updateReq.input('QTY', sql.Float, item.QTY);
          // Store UNIT price — getActiveBillItemsHandler returns h.SalesPrice directly
          // and the frontend multiplies by QTY for display. Do NOT multiply here.
          updateReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice);
          updateReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);
          updateReq.input('UserID', sql.NVarChar(50), userId);
          updateReq.input('TabelGrpID', sql.NVarChar(50), resolvedTableGrpId);
          updateReq.input('LPax', sql.Float, lPax);
          updateReq.input('FPax', sql.Float, fPax);
          updateReq.input('OrderType', sql.VarChar(5), orderTypeVal);

          await updateReq.query(`
            UPDATE dbo.Tbl_HoldUpsCloud
            SET QTY = @QTY, SalesPrice = @SalesPrice, ItemRemarks = @ItemRemarks, UserID = @UserID, TabelGrpID = @TabelGrpID, LPax = @LPax, FPax = @FPax, OrderType = @OrderType, InvoiceNo = @InvoiceNo, TxnDateTime = ${SQL_SRI_LANKA_NOW}
            WHERE TabelNo = @TabelNo AND InvoiceNo = @InvoiceNo AND ItemCode = @ItemCode
          `);
        } else {
          const insertReq = new sql.Request(transaction);
          insertReq.input('TabelNo', sql.NVarChar(50), tableNo);
          insertReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
          insertReq.input('QTY', sql.Float, item.QTY);
          // Store UNIT price — same reason as above
          insertReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice);
          insertReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);
          insertReq.input('UserID', sql.NVarChar(50), userId);
          insertReq.input('TabelGrpID', sql.NVarChar(50), resolvedTableGrpId);
          insertReq.input('LPax', sql.Float, lPax);
          insertReq.input('FPax', sql.Float, fPax);
          insertReq.input('OrderType', sql.VarChar(5), orderTypeVal);
          insertReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
          insertReq.input('IsPaid', sql.Bit, 0);
          insertReq.input('CusCode', sql.Char(10), cusCusCode);
          insertReq.input('CusName', sql.VarChar(200), cusNameRaw || ' ');

          await insertReq.query(`
            INSERT INTO dbo.Tbl_HoldUpsCloud (TabelNo, ItemCode, QTY, SalesPrice, ItemRemarks, UserID, TabelGrpID, LPax, FPax, OrderType, InvoiceNo, IsPaid, CusCode, CusName, TxnDateTime)
            VALUES (@TabelNo, @ItemCode, @QTY, @SalesPrice, @ItemRemarks, @UserID, @TabelGrpID, @LPax, @FPax, @OrderType, @InvoiceNo, @IsPaid, @CusCode, @CusName, ${SQL_SRI_LANKA_NOW})
          `);
        }

        const deltaQty = (rowExists || invoiceLessPosAddMore) ? (item.QTY - existingQty) : item.QTY;
        if (invoiceLessPosAddMore && deltaQty < 0) { const error=new Error('The POS bill quantity changed. Reopen the bill.');error.number=50017;throw error; }
        if (deltaQty !== 0 && !comboCodes.has(item.ItemCode)) {
          // Guard: invoiceNo must be a non-empty string here. An empty string is
          // sent as NULL by the mssql driver for NVarChar, violating the NOT NULL
          // constraint on Tbl_HoldUpsCloudTemp.InvoiceNo.
          if (!invoiceNo) {
            throw new Error('InvoiceNo is missing before Tbl_HoldUpsCloudTemp INSERT — order cannot be logged.');
          }
          const tempReq = new sql.Request(transaction);
          tempReq.input('TabelNo', sql.NVarChar(50), tableNo);
          tempReq.input('UserID', sql.NVarChar(50), userId);
          tempReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
          tempReq.input('QTY', sql.Float, deltaQty);
          tempReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);
          tempReq.input('VoidRemark', sql.NVarChar(500), ' ');
          tempReq.input('TabelGrpID', sql.NVarChar(50), resolvedTableGrpId);
          tempReq.input('LPax', sql.Float, lPax);
          tempReq.input('FPax', sql.Float, fPax);
          // Temp table also stores unit price for consistency
          tempReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice);
          tempReq.input('OrderType', sql.VarChar(5), orderTypeVal);
          tempReq.input('UserName', sql.VarChar(50), userFullName);
          tempReq.input('MgrID', sql.NVarChar(50), '0');
          tempReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
          tempReq.input('CusCode', sql.Char(10), cusCusCode);
          tempReq.input('CusName', sql.VarChar(200), cusNameRaw || ' ');
          if(hasOpenItems) { tempReq.input('OpenItm',sql.Char(1),item.OpenItm); tempReq.input('OpenItemDes',sql.VarChar(100),item.OpenItemDes); }

          await tempReq.query(`
            INSERT INTO dbo.Tbl_HoldUpsCloudTemp (TabelNo, UserID, ItemCode, QTY, ItemRemarks, VoidRemark, TabelGrpID, TxnDateTime, LPax, FPax, SalesPrice, MgrID, OrderType, AoR, UserName, InvoiceNo, CusCode, CusName${hasOpenItems ? ", OpenItm, OpenItemDes" : ""})
            VALUES (@TabelNo, @UserID, @ItemCode, @QTY, @ItemRemarks, @VoidRemark, @TabelGrpID, ${SQL_SRI_LANKA_NOW}, @LPax, @FPax, @SalesPrice, @MgrID, @OrderType, 'A', @UserName, @InvoiceNo, @CusCode, @CusName${hasOpenItems ? ', @OpenItm, @OpenItemDes' : ''})
          `);
        }
      }

      const savedComboGroups = [];
      for (const group of comboOrder.groups) {
        const comboProNo = await comboOrders.allocate(transaction,sql);
        const snapshot = { ...group.parent, setMenu:true, comboRmks:group.comboRmks, comboProNo, comboSelections:group.rows.filter(x=>!x.isParent).map(x=>({ ...x, quantity:1 })) };
        for (const row of group.rows) {
          const request = new sql.Request(transaction);
          request.input('TabelNo',sql.NVarChar(50),tableNo);
          request.input('UserID',sql.NVarChar(50),userId);
          request.input('ItemCode',sql.NVarChar(50),row.menuItemCode);
          request.input('QTY',sql.Float,1);
          request.input('ItemRemarks',sql.NVarChar(500),String(row.itemRemarks ?? row.ItemRemarks ?? '').slice(0,500));
          request.input('VoidRemark',sql.NVarChar(500),' ');
          request.input('TabelGrpID',sql.NVarChar(50),resolvedTableGrpId);
          request.input('LPax',sql.Float,lPax); request.input('FPax',sql.Float,fPax);
          request.input('SalesPrice',sql.Decimal(18,2),Number(row.salesPrice ?? row.SalesPrice));
          request.input('MgrID',sql.NVarChar(50),'0'); request.input('OrderType',sql.VarChar(5),orderTypeVal);
          request.input('UserName',sql.VarChar(50),userFullName); request.input('InvoiceNo',sql.NVarChar(50),invoiceNo);
          request.input('CusCode',sql.Char(10),cusCusCode); request.input('CusName',sql.VarChar(200),cusNameRaw || ' ');
          request.input('ComboProNo',sql.Char(10),comboProNo); request.input('PlateNo',sql.Int,row.plateNumber);
          request.input('ComboRmks',sql.NVarChar(500),group.comboRmks);
          await request.query(`INSERT INTO dbo.Tbl_HoldUpsCloudTemp
            (TabelNo,UserID,ItemCode,QTY,ItemRemarks,VoidRemark,TabelGrpID,TxnDateTime,LPax,FPax,SalesPrice,MgrID,OrderType,AoR,UserName,InvoiceNo,CusCode,CusName,ComboProNo,PlateNo,ComboRmks)
            VALUES(@TabelNo,@UserID,@ItemCode,@QTY,@ItemRemarks,@VoidRemark,@TabelGrpID,${SQL_SRI_LANKA_NOW},@LPax,@FPax,@SalesPrice,@MgrID,@OrderType,'A',@UserName,@InvoiceNo,@CusCode,@CusName,@ComboProNo,@PlateNo,@ComboRmks)`);
        }
        await comboOrders.writeComponents(transaction,sql,group,comboProNo,invoiceNo,componentContext);
        savedComboGroups.push(snapshot);
      }

    const isTakeAwayTable = tableNo && tableNo.toString().toUpperCase().startsWith('TA');
if (!isCustomTable && orderTypeVal !== 'TA' && tableNo && !isTakeAwayTable && tableNo !== 'TA-PENDING') {
  await setTableVaccantState(transaction, tableNo, 'N');
}
      const confirmResult = {
        ok:true, message:'Cart confirmed successfully',
        data:{ tableNo, itemCount:normalizedItems.length, invoiceNo, comboGroups:savedComboGroups,
          billItems:(comboOrder.groups.length || hasOpenItems) ? normalizedItems.map(row => {
            const source=items.find(x=>String(x.menuItemCode ?? x.itemCode ?? x.ItemCode).trim()===row.ItemCode);
            return { menuItemCode:row.ItemCode, menuItmDes:row.OpenItm==='Y'?row.OpenItemDes:(source?.menuItmDes || source?.description || row.ItemCode), openItm:row.OpenItm, openItemDes:row.OpenItemDes, salesPrice:row.SalesPrice, quantity:row.QTY, itemRemarks:row.ItemRemarks };
          }) : undefined,
        },
      };
      await transaction.commit();
      return res.status(200).json(confirmResult);
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      return sendSqlError(res, error, 'Failed to confirm cart');
    }
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }
};

const billingAddItemHandler = async (req, res) => {
  try {
    const body = req.body || {};
    const tableNo = pickString(body.tableNo ?? body.TableNo ?? body.TabelNo, 50);
    const { userId, loginName: userFullName } = getBearerUserInfo(req, body.userId ?? body.UserID ?? 'SYSTEM');


    const orderTypeVal = pickString(body.orderType ?? body.OrderType ?? '', 10) || 'DI';

    let tableGrpId = pickString(body.tableGrpId ?? body.TableGrpID ?? body.TabelGrpID ?? '', 50);
    let lPax = pickNumber(body.lPax ?? body.LPax ?? 0, 0);
    let fPax = pickNumber(body.fPax ?? body.FPax ?? 0, 0);
    const mgrId = pickString(body.mgrId ?? body.MgrID ?? '0', 50) || '0';
    // Only a hint: the invoice that belongs to the bill is worked out from the
    // table once the transaction is open, so the app can leave it out.
    let invoiceNo = pickString(body.invoiceNo ?? body.InvoiceNo ?? null, 50);

    const incomingItems = Array.isArray(body.items)
      ? body.items
      : (body.ItemCode || body.itemCode ? [body] : []);

    const normalizedItems = incomingItems.map((item) => ({
      ItemCode: pickString(item.ItemCode ?? item.itemCode, 50),
      QTY: Math.abs(pickNumber(item.QTY ?? item.qty ?? item.quantity ?? item.delta ?? 0, 0)),
      SalesPrice: pickNumber(item.SalesPrice ?? item.salesPrice ?? 0, 0),
      ItemRemarks: pickString(item.ItemRemarks ?? item.itemRemarks ?? '', 500),
    })).filter((item) => item.ItemCode && item.QTY > 0);

    if (!tableNo) return res.status(400).json({ ok: false, message: 'TabelNo is required.' });
    if (normalizedItems.length === 0) return res.status(400).json({ ok: false, message: 'At least one valid item is required.' });
    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      // Refuse before anything is written: the bill may have been settled while
      // this screen was open, and a save must never land on a closed bill.
      const addGuard = await guardOpenBill(transaction, tableNo, {
        expectedFingerprint: body.expectedFingerprint ?? body.fingerprint,
        invoiceNo,
      });
      if (addGuard) {
        await transaction.rollback();
        return res.status(addGuard.status).json(addGuard.body);
      }

      // One open bill per table: the invoice is the table's, not the caller's.
      invoiceNo = await resolveBillInvoice(transaction, tableNo, invoiceNo);
      if(await openItems.hasOpenRows(transaction,sql,invoiceNo))throw new Error('Open-item invoices cannot be edited with legacy billing actions.');
      if (await comboOrders.hasGroups(transaction,sql,invoiceNo)) throw new Error('Confirmed combo invoices cannot be edited using item-code billing actions yet.');

      if (orderTypeVal === 'TA') {
        tableGrpId = " ";
      } else if (!tableGrpId && tableNo) {
        try {
          const tblGrpReq = new sql.Request(transaction);
          tblGrpReq.input('TableNo', sql.NVarChar(50), tableNo);
          const tblGrpResult = await tblGrpReq.query('SELECT TableGroup FROM dbo.Tbl_Tables WHERE TableNo = @TableNo');
          if (tblGrpResult.recordset.length > 0 && tblGrpResult.recordset[0].TableGroup != null) {
            tableGrpId = pickString(tblGrpResult.recordset[0].TableGroup, 50);
          }
        } catch (_) {}
      }

      if (orderTypeVal !== 'TA' && (lPax <= 0 || fPax <= 0)) {
        const paxReq = new sql.Request(transaction);
        paxReq.input('TabelNo', sql.NVarChar(50), tableNo);
        const paxResult = await paxReq.query(`
          SELECT TOP 1 LPax, FPax
          FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK)
          WHERE TabelNo = @TabelNo
            AND (IsPaid = 0 OR IsPaid IS NULL)
            AND (ISNULL(LPax, 0) > 0 OR ISNULL(FPax, 0) > 0)
          ORDER BY TxnDateTime DESC
        `);
        const existingPax = paxResult.recordset?.[0];
        if (existingPax) {
          if (lPax <= 0) lPax = pickNumber(existingPax.LPax, 0);
          if (fPax <= 0) fPax = pickNumber(existingPax.FPax, 0);
        }
      }

      // ── Lookup CusCode/CusName from existing invoice row ─────────────────
      let billingCusCode = ' ';
      let billingCusName = ' ';
      try {
        const cusFromInvoice = await new sql.Request(transaction)
          .input('InvoiceNo', sql.NVarChar(50), invoiceNo)
          .query(`SELECT TOP 1 CusCode, CusName FROM dbo.Tbl_HoldUpsCloud WHERE InvoiceNo = @InvoiceNo AND LTRIM(RTRIM(ISNULL(CusCode,''))) != ''`);
        if (cusFromInvoice.recordset.length > 0) {
          billingCusCode = String(cusFromInvoice.recordset[0].CusCode || ' ').trim() || ' ';
          billingCusName = String(cusFromInvoice.recordset[0].CusName || ' ').trim() || ' ';
        }
      } catch (_) {}

      for (const item of normalizedItems) {
        try {
          const tempReq = new sql.Request(transaction);
          tempReq.input('TabelNo', sql.NVarChar(50), tableNo);
          tempReq.input('UserID', sql.NVarChar(50), userId);
          tempReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
          tempReq.input('QTY', sql.Float, item.QTY);
          tempReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice * item.QTY);
          tempReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);

          tempReq.input('TabelGrpID', sql.NVarChar(50), tableGrpId === " " ? " " : (tableGrpId || null));

          tempReq.input('LPax', sql.Float, lPax);
          tempReq.input('FPax', sql.Float, fPax);
          tempReq.input('MgrID', sql.NVarChar(50), mgrId || '0');
          tempReq.input('OrderType', sql.VarChar(5), orderTypeVal);
          tempReq.input('UserName', sql.VarChar(50), userFullName);

          tempReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
          tempReq.input('CusCode', sql.Char(10), billingCusCode);
          tempReq.input('CusName', sql.VarChar(200), billingCusName);

          await tempReq.query(`
            INSERT INTO dbo.Tbl_HoldUpsCloudTemp
              (TabelNo, UserID, ItemCode, QTY, SalesPrice, ItemRemarks, TabelGrpID, LPax, FPax, AoR, TxnDateTime, MgrID, OrderType, UserName, InvoiceNo, CusCode, CusName)
            VALUES
              (@TabelNo, @UserID, @ItemCode, @QTY, @SalesPrice, @ItemRemarks, @TabelGrpID, @LPax, @FPax, 'A', ${SQL_SRI_LANKA_NOW}, @MgrID, @OrderType, @UserName, @InvoiceNo, @CusCode, @CusName)
          `);

          // ── FIX: lookup MUST include InvoiceNo — the PK is (TabelNo, ItemCode, InvoiceNo).
          // Without InvoiceNo the SELECT never finds the existing row, falls through
          // to INSERT, and hits "Violation of PRIMARY KEY constraint PK_Tbl_HoldUpsCloud".
          const lookupReq = new sql.Request(transaction);
          lookupReq.input('TabelNo', sql.NVarChar(50), tableNo);
          lookupReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
          lookupReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);

          const existing = await lookupReq.query(`
            SELECT QTY
            FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
            WHERE TabelNo = @TabelNo
              AND ItemCode = @ItemCode
              AND InvoiceNo = @InvoiceNo
              AND (IsPaid = 0 OR IsPaid IS NULL)
          `);

          if (existing.recordset && existing.recordset.length > 0) {
            const updateReq = new sql.Request(transaction);
            updateReq.input('TabelNo', sql.NVarChar(50), tableNo);
            updateReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
            updateReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
            updateReq.input('QTY', sql.Float, item.QTY);
            updateReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice);
            updateReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);
            updateReq.input('UserID', sql.NVarChar(50), userId);
            updateReq.input('TabelGrpID', sql.NVarChar(50), tableGrpId === " " ? " " : tableGrpId);
            updateReq.input('LPax', sql.Float, lPax);
            updateReq.input('FPax', sql.Float, fPax);
            updateReq.input('OrderType', sql.VarChar(5), orderTypeVal);

            await updateReq.query(`
              UPDATE dbo.Tbl_HoldUpsCloud
              SET QTY = QTY + @QTY,
                  SalesPrice = COALESCE(@SalesPrice, SalesPrice),
                  ItemRemarks = CASE
                    WHEN NULLIF(LTRIM(RTRIM(@ItemRemarks)), '') IS NULL THEN ItemRemarks
                    WHEN NULLIF(LTRIM(RTRIM(ISNULL(ItemRemarks, ''))), '') IS NULL THEN @ItemRemarks
                    ELSE ISNULL(ItemRemarks, '') + '; ' + ISNULL(@ItemRemarks, '')
                  END,
                  UserID = @UserID,
                  TabelGrpID = @TabelGrpID,
                  LPax = @LPax,
                  FPax = @FPax,
                  OrderType = @OrderType,
                  TxnDateTime = ${SQL_SRI_LANKA_NOW}
              WHERE TabelNo = @TabelNo
                AND ItemCode = @ItemCode
                AND InvoiceNo = @InvoiceNo
                AND (IsPaid = 0 OR IsPaid IS NULL)
            `);
          } else {
            // ── FIX: INSERT must include InvoiceNo and IsPaid.
            // Previously missing InvoiceNo caused NULL collisions on the PK.
            const insertReq = new sql.Request(transaction);
            insertReq.input('TabelNo', sql.NVarChar(50), tableNo);
            insertReq.input('ItemCode', sql.NVarChar(50), item.ItemCode);
            insertReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
            insertReq.input('QTY', sql.Float, item.QTY);
            insertReq.input('SalesPrice', sql.Decimal(18, 2), item.SalesPrice);
            insertReq.input('ItemRemarks', sql.NVarChar(500), item.ItemRemarks);
            insertReq.input('UserID', sql.NVarChar(50), userId);
            insertReq.input('TabelGrpID', sql.NVarChar(50), tableGrpId === " " ? " " : tableGrpId);
            insertReq.input('LPax', sql.Float, lPax);
            insertReq.input('FPax', sql.Float, fPax);
            insertReq.input('OrderType', sql.VarChar(5), orderTypeVal);
            insertReq.input('IsPaid', sql.Bit, 0);
            insertReq.input('CusCode', sql.Char(10), billingCusCode);
            insertReq.input('CusName', sql.VarChar(200), billingCusName);

            await insertReq.query(`
              INSERT INTO dbo.Tbl_HoldUpsCloud
                (TabelNo, ItemCode, InvoiceNo, QTY, SalesPrice, ItemRemarks, UserID, TabelGrpID, LPax, FPax, OrderType, IsPaid, CusCode, CusName, TxnDateTime)
              VALUES
                (@TabelNo, @ItemCode, @InvoiceNo, @QTY, @SalesPrice, @ItemRemarks, @UserID, @TabelGrpID, @LPax, @FPax, @OrderType, @IsPaid, @CusCode, @CusName, ${SQL_SRI_LANKA_NOW})
            `);
          }
        } catch (err) {
          console.error(`[DB ERROR] Failed to save item: ${item.ItemCode} -> Error:`, err.message);
          throw err;
        }
      }

      await transaction.commit();
      return res.status(200).json({
        ok: true,
        message: 'Item added successfully',
        data: { tableNo, itemCount: normalizedItems.length },
      });
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      return sendSqlError(res, error, 'Failed to add item');
    }
  } catch (error) {
    return sendSqlError(res, error, 'Failed to add item');
  }
};

const billingRemoveItemHandler = async (req, res) => {
  try {
    const body = req.body || {};
    const TabelNo = body.TabelNo || body.TableNo || body.tableNo;
    const UserID = body.UserID || body.userId;
    const ItemCode = body.ItemCode || body.menuItemCode || body.itemCode;
    const QTY = body.QTY || body.qty || body.quantity;
    const VoidRemark = body.VoidRemark || body.voidRemark || body.ItemRemarks || body.itemRemarks || body.remarks;
    const ItemRemarks = body.ItemRemarks || body.itemRemarks || '';
    const MgrID = body.MgrID || body.mgrId;
    const TabelGrpID = body.TabelGrpID || body.TableGrpID || body.tableGrpId || '';
    const LPax = body.LPax ?? body.lPax ?? 0;
    const FPax = body.FPax ?? body.fPax ?? 0;
    const SalesPrice = body.SalesPrice ?? body.salesPrice ?? 0;

    const orderTypeVal = pickString(body.orderType ?? body.OrderType ?? '', 10) || 'DI';
    let InvoiceNo = body.InvoiceNo ?? body.invoiceNo ?? null;

    if (!TabelNo) return res.status(400).json({ success: false, message: 'TabelNo is required.' });
    if (!QTY || parseFloat(QTY) <= 0) return res.status(400).json({ success: false, message: 'QTY must be greater than zero.' });
    if (!ItemCode) return res.status(400).json({ success: false, message: 'ItemCode is required.' });
    const tableNoValue = pickString(TabelNo, 50);
    const { userId: _userId, loginName: userFullName } = getBearerUserInfo(req, 'SYSTEM');
    const userIdValue = pickString(UserID ?? _userId, 50) || 'SYSTEM';
    const itemCodeValue = pickString(ItemCode, 50);
    const qtyValue = Math.abs(pickNumber(QTY, 0));
    const itemRemarksValue = pickString(ItemRemarks ?? ' ', 500);
    const voidRemarkValue = pickString(VoidRemark ?? ' ', 500);
    const mgrIdValue = pickString(MgrID ?? '', 50);
    console.log('[VOID] MgrID received from frontend:', mgrIdValue);

    let tableGrpIdValue = pickString(TabelGrpID ?? '', 50);
    const lPaxValue = pickNumber(LPax, 0);
    const fPaxValue = pickNumber(FPax, 0);
    const salesPriceValue = pickNumber(SalesPrice, 0);

    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      // Same guard as an add: no write to a bill that has already gone.
      const removeGuard = await guardOpenBill(transaction, tableNoValue, {
        expectedFingerprint: body.expectedFingerprint ?? body.fingerprint,
        invoiceNo: InvoiceNo,
      });
      if (removeGuard) {
        await transaction.rollback();
        return res.status(removeGuard.status).json(removeGuard.body);
      }

      // Same table, same bill: the invoice is read off the bill, not taken from
      // the request, so a void can never land on a different bill.
      InvoiceNo = await resolveBillInvoice(transaction, tableNoValue, InvoiceNo);
      if(await openItems.hasOpenRows(transaction,sql,InvoiceNo))throw new Error('Open-item invoices cannot be edited with legacy billing actions.');
      if (await comboOrders.hasGroups(transaction,sql,InvoiceNo)) throw new Error('Confirmed combo invoices cannot be edited using item-code billing actions yet.');

      if (orderTypeVal === 'TA') {
        tableGrpIdValue = " ";
      } else if (!tableGrpIdValue && tableNoValue) {
        try {
          const tblGrpReq = new sql.Request(transaction);
          tblGrpReq.input('TableNo', sql.NVarChar(50), tableNoValue);
          const tblGrpResult = await tblGrpReq.query('SELECT TableGroup FROM dbo.Tbl_Tables WHERE TableNo = @TableNo');
          if (tblGrpResult.recordset.length > 0 && tblGrpResult.recordset[0].TableGroup != null) {
            tableGrpIdValue = pickString(tblGrpResult.recordset[0].TableGroup, 50);
          }
        } catch (_) {}
      }

      const checkReq = new sql.Request(transaction);
      checkReq.input('TabelNo', sql.NVarChar(50), tableNoValue);
      checkReq.input('ItemCode', sql.NVarChar(50), itemCodeValue);
      checkReq.input('InvoiceNo', sql.NVarChar(50), pickString(InvoiceNo, 50));

      // Scoped to THIS bill. Without InvoiceNo this used to reach rows of every
      // bill the table ever had, and it also could not see what the POS holds.
      const checkRes = await checkReq.query(`
        SELECT SUM(QTY) AS QTY
        FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
        WHERE LTRIM(RTRIM(TabelNo)) = @TabelNo
          AND LTRIM(RTRIM(ItemCode)) = @ItemCode
          AND LTRIM(RTRIM(ISNULL(InvoiceNo, ''))) = LTRIM(RTRIM(@InvoiceNo))
          AND (IsPaid = 0 OR IsPaid IS NULL)
      `);

      const cloudQty = Number(checkRes.recordset?.[0]?.QTY ?? 0) || 0;
      const posQty = await readPosQuantityForItem(transaction, tableNoValue, itemCodeValue);

      // Every line on the bill can be voided from here, the ones the POS opened
      // included. The void is written as an AoR='R' record for the central
      // system to apply; the app still writes nothing to Tbl_HoldUps.
      //
      // The bill quantity is the larger of the two sides: a line the POS already
      // merged is on the bill once, not twice.
      const billQty = Math.max(cloudQty, posQty);
      if (billQty <= 0) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: 'Item line not found on the active bill.' });
      }
      if (qtyValue > billQty) {
        await transaction.rollback();
        return res.status(400).json({
          success: false,
          message: `Transaction Denied: only ${billQty} of this item is on the bill.`,
        });
      }

      const logReq = new sql.Request(transaction);
      logReq.input('TabelNo', sql.NVarChar(50), tableNoValue);
      logReq.input('UserID', sql.NVarChar(50), userIdValue);
      logReq.input('ItemCode', sql.NVarChar(50), itemCodeValue);
      logReq.input('QTY', sql.Float, qtyValue);
      logReq.input('ItemRemarks', sql.NVarChar(500), itemRemarksValue);
      logReq.input('VoidRemark', sql.NVarChar(500), voidRemarkValue);
      logReq.input('MgrID', sql.NVarChar(50), mgrIdValue);

      logReq.input('TabelGrpID', sql.NVarChar(50), tableGrpIdValue === " " ? " " : (tableGrpIdValue || null));

      logReq.input('LPax', sql.Float, lPaxValue);
      logReq.input('FPax', sql.Float, fPaxValue);
      logReq.input('SalesPrice', sql.Decimal(18, 2), salesPriceValue);
      logReq.input('OrderType', sql.VarChar(5), orderTypeVal);
      logReq.input('UserName', sql.VarChar(50), userFullName);
      logReq.input('InvoiceNo', sql.NVarChar(50), pickString(InvoiceNo, 50));

      // Lookup CusCode/CusName from existing invoice row
      let removeCusCode = ' ';
      let removeCusName = ' ';
      try {
        const cusFromInvoice = await new sql.Request(transaction)
          .input('InvoiceNo', sql.NVarChar(50), pickString(InvoiceNo, 50))
          .query(`SELECT TOP 1 CusCode, CusName FROM dbo.Tbl_HoldUpsCloud WHERE InvoiceNo = @InvoiceNo AND LTRIM(RTRIM(ISNULL(CusCode,''))) != ''`);
        if (cusFromInvoice.recordset.length > 0) {
          removeCusCode = String(cusFromInvoice.recordset[0].CusCode || ' ').trim() || ' ';
          removeCusName = String(cusFromInvoice.recordset[0].CusName || ' ').trim() || ' ';
        }
      } catch (_) {}

      logReq.input('CusCode', sql.Char(10), removeCusCode);
      logReq.input('CusName', sql.VarChar(200), removeCusName);

      await logReq.query(`
        INSERT INTO dbo.Tbl_HoldUpsCloudTemp
          (TabelNo, UserID, ItemCode, QTY, ItemRemarks, VoidRemark, TabelGrpID, LPax, FPax, SalesPrice, MgrID, TxnDateTime, AoR, OrderType, UserName, InvoiceNo, CusCode, CusName)
        VALUES
          (@TabelNo, @UserID, @ItemCode, @QTY, @ItemRemarks, @VoidRemark, @TabelGrpID, @LPax, @FPax, @SalesPrice, @MgrID, ${SQL_SRI_LANKA_NOW}, 'R', @OrderType, @UserName, @InvoiceNo, @CusCode, @CusName)
      `);

      const updReq = new sql.Request(transaction);
      updReq.input('TabelNo', sql.NVarChar(50), tableNoValue);
      updReq.input('ItemCode', sql.NVarChar(50), itemCodeValue);
      updReq.input('QTY', sql.Float, qtyValue);
      updReq.input('InvoiceNo', sql.NVarChar(50), pickString(InvoiceNo, 50));

      await updReq.query(`
        UPDATE dbo.Tbl_HoldUpsCloud
        SET QTY = QTY - @QTY,
            TxnDateTime = ${SQL_SRI_LANKA_NOW}
        WHERE LTRIM(RTRIM(TabelNo)) = @TabelNo
          AND LTRIM(RTRIM(ItemCode)) = @ItemCode
          AND LTRIM(RTRIM(ISNULL(InvoiceNo, ''))) = LTRIM(RTRIM(@InvoiceNo))
          AND (IsPaid = 0 OR IsPaid IS NULL)
      `);

      const delReq = new sql.Request(transaction);
      delReq.input('TabelNo', sql.NVarChar(50), tableNoValue);
      delReq.input('ItemCode', sql.NVarChar(50), itemCodeValue);
      delReq.input('InvoiceNo', sql.NVarChar(50), pickString(InvoiceNo, 50));

      await delReq.query(`
        DELETE FROM dbo.Tbl_HoldUpsCloud
        WHERE LTRIM(RTRIM(TabelNo)) = @TabelNo
          AND LTRIM(RTRIM(ItemCode)) = @ItemCode
          AND LTRIM(RTRIM(ISNULL(InvoiceNo, ''))) = LTRIM(RTRIM(@InvoiceNo))
          AND (IsPaid = 0 OR IsPaid IS NULL)
          AND QTY <= 0
      `);

      await transaction.commit();
      return res.status(200).json({ success: true });
    } catch (innerErr) {
      try { await transaction.rollback(); } catch (_) {}
      return res.status(500).json({ success: false, message: innerErr?.message || 'Failed to remove item.' });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: error?.message || 'Failed to remove item.' });
  }
};

// ─── FIX: getActiveBillItemsHandler — now includes OrderType in SELECT & response ──
const getActiveBillItemsHandler = async (req, res) => {
  try {
    const tableNo   = pickString(req.query?.tableNo   ?? req.body?.tableNo   ?? req.body?.TableNo,   50);
    const invoiceNo = pickString(req.query?.invoiceNo ?? req.body?.invoiceNo ?? req.body?.InvoiceNo, 50);

    if (!tableNo && !invoiceNo) {
      return res.status(400).json({ ok: false, message: 'tableNo or invoiceNo is required.' });
    }

    const pool    = await poolPromise;
    const request = pool.request();
    let whereClause = '';

    if (invoiceNo) {
      request.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
      whereClause = 'WHERE h.InvoiceNo = @InvoiceNo AND (h.IsPaid = 0 OR h.IsPaid IS NULL)';
    } else {
      request.input('TabelNo', sql.NVarChar(50), tableNo);
      whereClause = 'WHERE h.TabelNo = @TabelNo AND (h.IsPaid = 0 OR h.IsPaid IS NULL)';
    }

    // Tbl_HoldUpsCloud is the quantity source. Vw_MenuAssignment may have
    // several hierarchy/assignment rows for one MenuItemCode, so joining it
    // directly would multiply h.QTY before SUM() (for example 1 becomes 4).
    // First collapse the view to one display name per item code.
    const result = await request.query(`
      WITH AssignedMenuNames AS (
        SELECT
          LTRIM(RTRIM(MenuItemCode)) AS MenuItemCode,
          MAX(NULLIF(LTRIM(RTRIM(MenuItmDes)), '')) AS MenuItmDes
        FROM dbo.Vw_MenuAssignment WITH (NOLOCK)
        GROUP BY LTRIM(RTRIM(MenuItemCode))
      )
      SELECT
        h.TabelNo, h.ItemCode,
        MAX(COALESCE(NULLIF(LTRIM(RTRIM(m.MenuItmDes)), ''), h.ItemCode)) AS MenuItmDes,
        SUM(h.QTY) AS QTY,
        MAX(h.SalesPrice) AS SalesPrice,
        MAX(COALESCE(h.ItemRemarks, '')) AS ItemRemarks,
        MAX(h.TabelGrpID) AS TabelGrpID,
        MAX(h.UserID) AS UserID,
        MAX(h.LPax) AS LPax,
        MAX(h.FPax) AS FPax,
        MAX(h.TxnDateTime) AS TxnDateTime,
        MAX(h.InvoiceNo) AS InvoiceNo,
        MAX(CAST(h.IsPaid AS INT)) AS IsPaid,
        MAX(h.OrderType) AS OrderType,
        (
          -- Scoped to THIS table as well as the invoice: an invoice number can
          -- sit on rows of more than one bill, and taking the largest total of
          -- them put another bill's money on this screen.
          SELECT TOP 1 hu.BillNetTotal
          FROM dbo.Tbl_HoldUps hu
          WHERE LTRIM(RTRIM(hu.CloudInvNo)) = LTRIM(RTRIM(MAX(h.InvoiceNo)))
            AND LTRIM(RTRIM(hu.TableNo)) = LTRIM(RTRIM(h.TabelNo))
          ORDER BY hu.BillNetTotal DESC
        ) AS BillNetTotal
      FROM dbo.Tbl_HoldUpsCloud h
      LEFT JOIN AssignedMenuNames m
        ON m.MenuItemCode = LTRIM(RTRIM(h.ItemCode))
      ${whereClause}
      GROUP BY h.TabelNo, h.ItemCode
      ORDER BY MAX(h.TxnDateTime), h.ItemCode
    `);

    const first = result.recordset[0];
    const firstNonZeroLPax = result.recordset.find((row) => Number(row.LPax ?? 0) > 0)?.LPax;
    const firstNonZeroFPax = result.recordset.find((row) => Number(row.FPax ?? 0) > 0)?.FPax;

    // BillNetTotal from Tbl_HoldUps (matched via CloudInvNo). Null when the
    // bill has not yet been posted/settled in the back-office system.
    const firstNetTotal = result.recordset.find(
      (row) => row.BillNetTotal !== null && row.BillNetTotal !== undefined
    )?.BillNetTotal ?? null;

    return res.json({
      ok: true,
      data: {
        tableNo: first?.TabelNo ?? tableNo,
        invoiceNo: first?.InvoiceNo ?? invoiceNo ?? null,
        lPax: Number(firstNonZeroLPax ?? first?.LPax ?? 0),
        fPax: Number(firstNonZeroFPax ?? first?.FPax ?? 0),
        tableGrpId: first?.TabelGrpID ?? '',
        userId: first?.UserID ?? '',
        orderType: pickString(first?.OrderType, 10) || 'DI',
        isPaid: first ? Boolean(first.IsPaid) : false,
        // BillNetTotal from dbo.Tbl_HoldUps matched by CloudInvNo = InvoiceNo
        billNetTotal: firstNetTotal !== null ? Number(firstNetTotal) : null,
        items: result.recordset.map((row) => ({
          menuItemCode: row.ItemCode,
          menuItmDes: row.MenuItmDes,
          salesPrice: Number(row.SalesPrice ?? 0),
          quantity: Number(row.QTY ?? 0),
          itemRemarks: row.ItemRemarks ?? '',
        })),
      },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message || 'Failed to load active bill items.' });
  }
};

// ── Unpaid Bills (DB-driven billing) ────────────────────────────────────────

const getUnpaidBillsHandler = async (req, res) => {
  try {
    let callerUserId  = null;
    let callerGroupId = null;
    try {
      const authHeader = (req.get && req.get('authorization')) || req.headers.authorization || '';
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const decoded = jwt.verify(authHeader.slice(7).trim(), JWT_SECRET_KEY);
        if (decoded && typeof decoded === 'object') {
          callerUserId  = pickString(decoded.userId,  50) || null;
          callerGroupId = pickString(decoded.groupId, 20) || null;
        }
      }
    } catch (_) { /* unauthenticated */ }

    const isManager = callerGroupId === '003';

    const pool    = await poolPromise;
    const request = pool.request();

    let whereClause = 'WHERE IsPaid = 0';
    if (!isManager) {
      if (!callerUserId) return res.json({ ok: true, data: [] });
      request.input('CallerUserId', sql.NVarChar(50), callerUserId);
      whereClause += ' AND UserID = @CallerUserId';
    }

    const result = await request.query(`
      SELECT
        InvoiceNo,
        TabelNo,
        UserID,
        MAX(TxnDateTime) AS OrderTime,
        SUM(QTY * SalesPrice) AS TotalAmount
      FROM dbo.Tbl_HoldUpsCloud
      ${whereClause}
      GROUP BY InvoiceNo, TabelNo, UserID
      ORDER BY MAX(TxnDateTime) DESC
    `);

    console.log('[Backend] /api/unpaid-bills caller=', callerUserId, 'groupId=', callerGroupId, 'isManager=', isManager, 'rows=', result.recordset.length);

    return res.json({
      ok: true,
      data: result.recordset.map((row) => ({
        invoiceNo:   row.InvoiceNo,
        tableNo:     row.TabelNo,
        userId:      row.UserID,
        orderTime:   row.OrderTime,
        totalAmount: Number(row.TotalAmount ?? 0),
      })),
    });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message || 'Failed to load unpaid bills.' });
  }
};

// ─── FIX: getBillItemsHandler — now includes OrderType ─────────────────────────
const getBillItemsHandler = async (req, res) => {
  try {
    const invoiceNo = pickString(req.query?.invoiceNo, 50);
    const tableNo = pickString(req.query?.tableNo, 50);

    if (!invoiceNo && !tableNo) {
      return res.status(400).json({ ok: false, message: 'invoiceNo or tableNo is required.' });
    }

    const pool = await poolPromise;
    const request = pool.request();
    let whereClause = '';

    if (invoiceNo) {
      request.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
      whereClause = 'WHERE h.InvoiceNo = @InvoiceNo';
    } else {
      request.input('TabelNo', sql.NVarChar(50), tableNo);
      whereClause = 'WHERE h.TabelNo = @TabelNo AND h.IsPaid = 0';
    }

    // Tbl_HoldUpsCloud holds the real quantity. Collapse the menu-assignment
    // view to a single label per code before joining it, otherwise multiple
    // assignments make SUM(h.QTY) return a multiplied quantity.
    const result = await request.query(`
      WITH AssignedMenuNames AS (
        SELECT
          LTRIM(RTRIM(MenuItemCode)) AS MenuItemCode,
          MAX(NULLIF(LTRIM(RTRIM(MenuItmDes)), '')) AS MenuItmDes
        FROM dbo.Vw_MenuAssignment WITH (NOLOCK)
        GROUP BY LTRIM(RTRIM(MenuItemCode))
      )
      SELECT
        MAX(h.InvoiceNo) AS InvoiceNo, h.TabelNo, h.ItemCode,
        MAX(COALESCE(NULLIF(LTRIM(RTRIM(m.MenuItmDes)), ''), h.ItemCode)) AS MenuItmDes,
        SUM(h.QTY) AS QTY,
        MAX(h.SalesPrice) AS SalesPrice,
        MAX(COALESCE(h.ItemRemarks, '')) AS ItemRemarks,
        MAX(h.TabelGrpID) AS TabelGrpID,
        MAX(h.UserID) AS UserID,
        MAX(h.LPax) AS LPax,
        MAX(h.FPax) AS FPax,
        MAX(h.TxnDateTime) AS TxnDateTime,
        MAX(CAST(h.IsPaid AS INT)) AS IsPaid,
        MAX(h.OrderType) AS OrderType,
        (
          SELECT TOP 1 hu.BillNetTotal
          FROM dbo.Tbl_HoldUps hu
          WHERE LTRIM(RTRIM(hu.CloudInvNo)) = LTRIM(RTRIM(MAX(h.InvoiceNo)))
          ORDER BY hu.BillNetTotal DESC
        ) AS BillNetTotal
      FROM dbo.Tbl_HoldUpsCloud h
      LEFT JOIN AssignedMenuNames m
        ON m.MenuItemCode = LTRIM(RTRIM(h.ItemCode))
      ${whereClause}
      GROUP BY h.TabelNo, h.ItemCode
      ORDER BY MAX(h.TxnDateTime), h.ItemCode
    `);

    if (result.recordset.length === 0) {
      return res.json({ ok: true, data: { invoiceNo: invoiceNo || null, tableNo: tableNo || null, items: [], totalAmount: 0 } });
    }

    let items = result.recordset.map((row) => ({
      menuItemCode: row.ItemCode,
      menuItmDes: row.MenuItmDes,
      salesPrice: Number(row.SalesPrice ?? 0),
      quantity: Number(row.QTY ?? 0),
      itemRemarks: row.ItemRemarks ?? '',
    }));


    const totalAmount = items.reduce((sum, it) => sum + it.salesPrice * it.quantity, 0);
    const first = result.recordset[0];
    const firstNonZeroLPax = result.recordset.find((row) => Number(row.LPax ?? 0) > 0)?.LPax;
    const firstNonZeroFPax = result.recordset.find((row) => Number(row.FPax ?? 0) > 0)?.FPax;

    // BillNetTotal: use the value from the first row that has a non-null BillNetTotal.
    // If no matching Tbl_HoldUps record exists yet (bill not yet settled/posted),
    // fall back to null so the frontend can hide the Net Total row gracefully.
    const firstNetTotal = result.recordset.find(
      (row) => row.BillNetTotal !== null && row.BillNetTotal !== undefined
    )?.BillNetTotal ?? null;

    return res.json({
      ok: true,
      data: {
        invoiceNo: first.InvoiceNo,
        tableNo: first.TabelNo,
        lPax: Number(firstNonZeroLPax ?? first.LPax ?? 0),
        fPax: Number(firstNonZeroFPax ?? first.FPax ?? 0),
        // ─── FIX: Return OrderType ──────────────────────────────────────────
        orderType: pickString(first.OrderType, 10) || 'DI',
        orderTime: first.TxnDateTime,
        isPaid: Boolean(first.IsPaid),
        items,
        totalAmount,
        // BillNetTotal from dbo.Tbl_HoldUps matched by CloudInvNo = InvoiceNo
        billNetTotal: firstNetTotal !== null ? Number(firstNetTotal) : null,
      },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message || 'Failed to load bill items.' });
  }
};

const payBillHandler = async (req, res) => {
  try {
    const invoiceNo = pickString(req.body?.invoiceNo ?? req.body?.InvoiceNo, 50);
    const requestedTableNo = pickString(req.body?.tableNo ?? req.body?.TableNo ?? req.body?.TabelNo, 50);
    if (!invoiceNo) {
      return res.status(400).json({ ok: false, message: 'invoiceNo is required.' });
    }

    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

      const lookupReq = new sql.Request(transaction);
      lookupReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
      const billLookup = await lookupReq.query(`
        SELECT TOP 1 TabelNo
        FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK)
        WHERE InvoiceNo = @InvoiceNo
      `);

      const billTableNo = pickString(requestedTableNo || billLookup.recordset?.[0]?.TabelNo, 50);
      if (billLookup.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({
          ok: false,
          code: 'BILL_CLOSED',
          message: 'No open bill was found for that invoice. It may already be settled.',
        });
      }

      // The cashier may have taken the payment already. Saying so is far more
      // useful than silently updating a bill that no longer exists.
      const payGuard = await guardOpenBill(transaction, billTableNo, {
        expectedFingerprint: req.body?.expectedFingerprint ?? req.body?.fingerprint,
        invoiceNo,
      });
      if (payGuard) {
        await transaction.rollback();
        return res.status(payGuard.status).json(payGuard.body);
      }

      // Guard: never close the bill while the POS still has to take the last
      // items onto it. Closing first would mark paid rows that the POS has not
      // seen yet, and the table would be freed with items still in the kitchen.
      const pendingReq = new sql.Request(transaction);
      pendingReq.input('InvoiceNo', sql.NVarChar(50), invoiceNo);
      pendingReq.input('TableNo', sql.NVarChar(50), String(billTableNo ?? ''));
      const pendingResult = await pendingReq.query(`
        SELECT
          SUM(ISNULL(c.QTY, 0)) AS CloudQty,
          SUM(ISNULL(p.PosQty, 0)) AS PosQty
        FROM (
          SELECT LTRIM(RTRIM(ItemCode)) AS ItemCode, SUM(QTY) AS QTY
          FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK)
          WHERE InvoiceNo = @InvoiceNo AND (IsPaid = 0 OR IsPaid IS NULL)
          GROUP BY LTRIM(RTRIM(ItemCode))
        ) c
        LEFT JOIN (
          SELECT LTRIM(RTRIM(ItemCode)) AS ItemCode, SUM(Qty) AS PosQty
          FROM dbo.Tbl_HoldUps WITH (NOLOCK)
          WHERE LTRIM(RTRIM(TableNo)) = @TableNo AND ISNULL(CANCEL, 0) = 0
          GROUP BY LTRIM(RTRIM(ItemCode))
        ) p ON p.ItemCode = c.ItemCode
      `);

      const pendingRow = pendingResult.recordset?.[0] ?? null;
      const cloudQty = Number(pendingRow?.CloudQty ?? 0) || 0;
      const posQty = Number(pendingRow?.PosQty ?? 0) || 0;
      const notPostedQty = Math.round((cloudQty - posQty) * 1000) / 1000;
      if (notPostedQty > 0) {
        await transaction.rollback();
        return res.status(409).json({
          ok: false,
          pendingQty: notPostedQty,
          message: `The POS has not posted the last ${notPostedQty} item(s) yet. Try again in a few seconds.`,
        });
      }

      const result = await new sql.Request(transaction)
        .input('InvoiceNo', sql.NVarChar(50), invoiceNo)
        .query('UPDATE dbo.Tbl_HoldUpsCloud SET IsPaid = 1 WHERE InvoiceNo = @InvoiceNo');

      if (!result.rowsAffected || !result.rowsAffected[0]) {
        throw new Error('No bill found for that invoice number.');
      }

      // Only set table to vacant for non-TA orders
      const isTakeAway = billTableNo && billTableNo.toString().toUpperCase().startsWith('TA');
      if (billTableNo && !isTakeAway) {
        await setTableVaccantState(transaction, billTableNo, 'Y');
      }

      await transaction.commit();
      return res.json({ ok: true, message: 'Bill marked as paid', data: { invoiceNo, tableNo: billTableNo || null } });
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      return res.status(500).json({ ok: false, message: error.message || 'Failed to pay bill.' });
    }
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message || 'Failed to pay bill.' });
  }
};

const updateTableStatusHandler = async (req, res) => {
  const body = req.body || {};
  const tableId = pickString(body.tableId ?? body.tableNo ?? body.TableNo ?? body.TableId, 50);
  const status = normalizeVaccantStatus(body.status ?? body.Vaccant);

  if (!tableId) {
    return res.status(400).json({ ok: false, message: 'tableId is required.' });
  }
  if (!status) {
    return res.status(400).json({ ok: false, message: "status must be either 'Y' or 'N'." });
  }

  try {
    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);

    try {
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      await setTableVaccantState(transaction, tableId, status);
      await transaction.commit();
      return res.json({ ok: true, message: 'Table status updated successfully.', data: { tableId, status } });
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      return res.status(500).json({ ok: false, message: error.message || 'Failed to update table status.' });
    }
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message || 'Failed to update table status.' });
  }
};

// ─── Open bills, by TABLE NO (read-only) ─────────────────────────────────────
// The Bill list and the bill detail are both served from dbo.Tbl_HoldUps, the
// table the POS / central system keeps its open bills in. Tbl_HoldUpsCloud is
// written by this app only, and is used here for one thing: showing the lines
// the app added that the central system has not merged into the bill yet.
//
// Nothing in this block writes anything. Rows disappear from Tbl_HoldUps when a
// bill is closed, so "rows exist" is the only open/closed test needed.
const OPEN_BILLS_SQL = `
  SELECT
    LTRIM(RTRIM(TableNo))                              AS TableNo,
    COUNT(DISTINCT LTRIM(RTRIM(ItemCode)))             AS Items,
    SUM(Qty)                                           AS Qty,
    SUM(Qty * SalesPrice)                              AS Amount,
    MAX(ISNULL(BillNetTotal, 0))                       AS NetTotal,
    MAX(TxnDate)                                       AS LastTime,
    MAX(NULLIF(LTRIM(RTRIM(OrderMode)), ''))           AS OrderMode,
    MAX(NULLIF(LTRIM(RTRIM(StewId)), ''))              AS Steward,
    MAX(NULLIF(LTRIM(RTRIM(ISNULL(NOPax, ''))), ''))    AS Pax,
    MAX(NULLIF(LTRIM(RTRIM(CloudInvNo)), ''))          AS CloudInvNo,
    MAX(CASE WHEN LTRIM(RTRIM(CloudInvNo)) <> '' THEN 1 ELSE 0 END) AS HasInvoice
  FROM dbo.Tbl_HoldUps WITH (NOLOCK)
  WHERE ISNULL(CANCEL, 0) = 0
  GROUP BY LTRIM(RTRIM(TableNo))
`;

const billNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

// CloudInvNo is the invoice this app generated for the bill and the central
// system attached to its rows. No invoice means the POS opened the bill.
// The one value written when a bill was opened at the POS and therefore has no
// invoice. A single space, never '' - the driver turns '' into NULL.
const BILL_NO_INVOICE = ' ';

const mintInvoiceNo = async (request) => {
  const sriLankaNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const datePart = sriLankaNow.toISOString().slice(0, 10).replace(/-/g, '');
  const seqResult = await request.query(`
    UPDATE dbo.Tbl_Serials
    SET SeriNo = CASE WHEN SeriDate = CAST(DATEADD(MINUTE, 330, GETUTCDATE()) AS DATE) THEN CAST(CAST(SeriNo AS INT) + 1 AS CHAR(10)) ELSE '1' END,
        SeriDate = CAST(DATEADD(MINUTE, 330, GETUTCDATE()) AS DATE)
    OUTPUT CAST(INSERTED.SeriNo AS INT) AS SeriNo
    WHERE SeriCode = 'INV'
  `);
  if (!seqResult.recordset || seqResult.recordset.length === 0) {
    throw new Error("No 'INV' row found in Tbl_Serials. Please ensure SeriCode='INV' exists.");
  }
  const seq = Number(seqResult.recordset[0].SeriNo);
  return `INV-${datePart}-${String(seq).padStart(3, '0')}`;
};

// Which invoice does this table's bill carry?
//
//   1. the invoice this app already wrote for the table   -> keep it
//   2. the invoice the POS attached to the bill (CloudInvNo) -> keep it
//   3. the POS holds a bill but nobody invoiced it         -> ' ' (no invoice)
//   4. the table has no bill at all                        -> mint a new one
//
// The app never decides this, and it never has to send anything for it to work.
// Everything runs inside the caller's transaction with UPDLOCK/HOLDLOCK so two
// devices cannot mint two bills for one table.
const resolveBillInvoice = async (transaction, tableNo, explicitInvoiceNo) => {
  const table = String(tableNo ?? '').trim();
  const explicit = String(explicitInvoiceNo ?? '').trim();
  if (!table) return explicit;

  const cloudReq = new sql.Request(transaction);
  cloudReq.input('TabelNo', sql.NVarChar(50), table);
  const cloudResult = await cloudReq.query(`
    SELECT TOP 1 LTRIM(RTRIM(InvoiceNo)) AS InvoiceNo
    FROM dbo.Tbl_HoldUpsCloud WITH (UPDLOCK, HOLDLOCK)
    WHERE LTRIM(RTRIM(TabelNo)) = @TabelNo
      AND (IsPaid = 0 OR IsPaid IS NULL)
      AND LTRIM(RTRIM(ISNULL(InvoiceNo, ''))) <> ''
    ORDER BY TxnDateTime DESC
  `);
  const tableInvoice = String(cloudResult.recordset?.[0]?.InvoiceNo ?? '').trim();
  if (tableInvoice) return tableInvoice;

  const posReq = new sql.Request(transaction);
  posReq.input('TableNo', sql.NVarChar(50), table);
  const posResult = await posReq.query(`
    SELECT
      COUNT(*) AS BillRows,
      MAX(NULLIF(LTRIM(RTRIM(CloudInvNo)), '')) AS CloudInvNo
    FROM dbo.Tbl_HoldUps WITH (NOLOCK)
    WHERE LTRIM(RTRIM(TableNo)) = @TableNo
      AND ISNULL(CANCEL, 0) = 0
  `);
  const posRow = posResult.recordset?.[0] ?? null;
  const posInvoice = String(posRow?.CloudInvNo ?? '').trim();
  if (posInvoice) return posInvoice;

  if (Number(posRow?.BillRows ?? 0) > 0) {
    // The POS opened this bill. It has no invoice and must never get one.
    return BILL_NO_INVOICE;
  }

  if (explicit && explicit !== BILL_NO_INVOICE) return explicit;

  return mintInvoiceNo(new sql.Request(transaction));
};

// How much of a line the POS has already taken onto the bill. Anything above
// this is still this app's own and is the only part the app may change.
const readPosQuantityForItem = async (transaction, tableNo, itemCode) => {
  const req = new sql.Request(transaction);
  req.input('TableNo', sql.NVarChar(50), tableNo);
  req.input('ItemCode', sql.NVarChar(50), itemCode);
  const result = await req.query(`
    SELECT SUM(Qty) AS PosQty
    FROM dbo.Tbl_HoldUps WITH (NOLOCK)
    WHERE LTRIM(RTRIM(TableNo)) = @TableNo
      AND LTRIM(RTRIM(ItemCode)) = @ItemCode
      AND ISNULL(CANCEL, 0) = 0
  `);
  return billNumber(result.recordset?.[0]?.PosQty);
};

// ---------------------------------------------------------------------------
// Is this table's bill still open?
//
// A bill disappears from Tbl_HoldUps the moment the cashier settles it, so the
// app must ask again before it writes anything - the list it was showing may be
// minutes old. Two tables decide it:
//
//   Tbl_HoldUps       rows and not cancelled  -> the POS holds an open bill
//   Tbl_HoldUpsCloud  rows still unpaid       -> the app holds an open bill
//
// Either one is enough. A freshly confirmed order lives only in the cloud for a
// second or two before the POS merges it, and it is a perfectly valid bill in
// that window - the POS rows simply have not appeared yet.
const readBillState = async (runner, tableNo) => {
  const table = String(tableNo ?? '').trim();
  if (!table) return { tableNo: '', billIsOpen: false, state: 'closed', posRows: 0, cloudRows: 0, lastTime: null };

  const posReq = runner.request();
  posReq.input('TableNo', sql.NVarChar(50), table);
  const posResult = await posReq.query(`
    SELECT COUNT(*) AS PosRows, MAX(TxnDate) AS LastTime
    FROM dbo.Tbl_HoldUps WITH (NOLOCK)
    WHERE LTRIM(RTRIM(TableNo)) = @TableNo
      AND ISNULL(CANCEL, 0) = 0
  `);

  const cloudReq = runner.request();
  cloudReq.input('TabelNo', sql.NVarChar(50), table);
  const cloudResult = await cloudReq.query(`
    SELECT COUNT(*) AS CloudRows
    FROM dbo.Tbl_HoldUpsCloud WITH (NOLOCK)
    WHERE LTRIM(RTRIM(TabelNo)) = @TabelNo
      AND (IsPaid = 0 OR IsPaid IS NULL)
  `);

  const posRows = Number(posResult.recordset?.[0]?.PosRows ?? 0) || 0;
  const cloudRows = Number(cloudResult.recordset?.[0]?.CloudRows ?? 0) || 0;
  const open = posRows > 0 || cloudRows > 0;

  return {
    tableNo: table,
    billIsOpen: open,
    state: open ? 'open' : 'closed',
    posRows,
    cloudRows,
    lastTime: posResult.recordset?.[0]?.LastTime ?? null,
  };
};

// A short value that changes when the bill on a table is replaced by a new one.
// The bill screen takes it when it loads and sends it back when saving, so a
// save that lands on somebody else's brand-new bill can be refused instead of
// quietly adding food to the wrong customer.
//
// Two parts only: the table, and the bill's own invoice number. Deliberately no
// timestamp - the bill's last activity moves every time a line is touched, so a
// time in the key would read a perfectly normal bill as changed.
const billFingerprint = (state, invoiceNo) => [
  String(state?.tableNo ?? '').trim(),
  String(invoiceNo ?? '').trim(),
].join('|');

// Runs inside the caller's transaction, before anything is written. Returns
// null when the bill may be changed, or the response body to send back.
const guardOpenBill = async (transaction, tableNo, options) => {
  const state = await readBillState(transaction, tableNo);
  if (!state.billIsOpen) {
    return {
      status: 409,
      body: {
        ok: false,
        success: false,
        code: 'BILL_CLOSED',
        billIsOpen: false,
        message: 'This bill was settled or voided. Nothing was saved.',
      },
    };
  }

  const expected = String(options?.expectedFingerprint ?? '').trim();
  if (expected) {
    const current = billFingerprint(state, options?.invoiceNo);
    if (expected !== current) {
      return {
        status: 409,
        body: {
          ok: false,
          success: false,
          code: 'BILL_CHANGED',
          billIsOpen: true,
          message: 'A different bill is open on this table now. Reopen the bill before changing it.',
        },
      };
    }
  }

  return null;
};

const mapOpenBillRow = (row) => {
  const invoiceNo = String(row.CloudInvNo ?? '').trim();
  const netTotal = billNumber(row.NetTotal);
  return {
    tableNo: String(row.TableNo ?? '').trim(),
    billType: invoiceNo ? 'app' : 'pos',
    invoiceNo: invoiceNo || null,
    items: billNumber(row.Items),
    qty: billNumber(row.Qty),
    itemsTotal: Math.round(billNumber(row.Amount) * 100) / 100,
    netTotal: netTotal > 0 ? netTotal : null,
    orderMode: String(row.OrderMode ?? '').trim(),
    steward: String(row.Steward ?? '').trim(),
    pax: String(row.Pax ?? '').trim(),
    lastTime: row.LastTime ?? null,
  };
};

// The app's own lines for a table, aggregated per item, so the bill can show
// what the central system has not merged yet without listing the same dish twice.
const loadCloudLinesForTable = async (pool, tableNo) => {
  const result = await pool.request()
    .input('TableNo', sql.NVarChar(50), tableNo)
    .query(`
      WITH AssignedMenuNames AS (
        SELECT LTRIM(RTRIM(MenuItemCode)) AS MenuItemCode,
               MAX(NULLIF(LTRIM(RTRIM(MenuItmDes)), '')) AS MenuItmDes
        FROM dbo.Vw_MenuAssignment WITH (NOLOCK)
        GROUP BY LTRIM(RTRIM(MenuItemCode))
      )
      SELECT
        LTRIM(RTRIM(h.ItemCode)) AS ItemCode,
        MAX(COALESCE(NULLIF(LTRIM(RTRIM(m.MenuItmDes)), ''), LTRIM(RTRIM(h.ItemCode)))) AS ItemDes,
        SUM(h.QTY) AS Qty,
        MAX(h.SalesPrice) AS SalesPrice,
        MAX(ISNULL(h.ItemRemarks, '')) AS Remark,
        MAX(h.TxnDateTime) AS LastTime
      FROM dbo.Tbl_HoldUpsCloud h WITH (NOLOCK)
      LEFT JOIN AssignedMenuNames m ON m.MenuItemCode = LTRIM(RTRIM(h.ItemCode))
      WHERE LTRIM(RTRIM(h.TabelNo)) = @TableNo
        AND (h.IsPaid = 0 OR h.IsPaid IS NULL)
      GROUP BY LTRIM(RTRIM(h.ItemCode))
      ORDER BY LTRIM(RTRIM(h.ItemCode))
    `);
  return result.recordset ?? [];
};

// Everything the bill screen needs, in one shot.
const loadTableBill = async (pool, tableNo) => {
  const headResult = await pool.request()
    .input('TableNo', sql.NVarChar(50), tableNo)
    .query(`${OPEN_BILLS_SQL}
      HAVING LTRIM(RTRIM(TableNo)) = @TableNo
    `);

  const linesResult = await pool.request()
    .input('TableNo', sql.NVarChar(50), tableNo)
    .query(`
      SELECT
        LTRIM(RTRIM(ItemCode)) AS ItemCode,
        LTRIM(RTRIM(ItemDes))  AS ItemDes,
        SUM(Qty)               AS Qty,
        MAX(SalesPrice)        AS SalesPrice,
        MAX(LTRIM(RTRIM(ISNULL(KOTBOT, ''))))        AS KOTBOT,
        MAX(ISNULL(PrintedQty, 0))                   AS PrintedQty,
        MAX(LTRIM(RTRIM(ISNULL(KOTBOTAddings, '')))) AS Remark,
        MAX(LTRIM(RTRIM(ISNULL(VOIDREMARKS, ''))))   AS VoidRemark,
        MAX(TxnDate)           AS LastTime
      FROM dbo.Tbl_HoldUps WITH (NOLOCK)
      WHERE LTRIM(RTRIM(TableNo)) = @TableNo AND ISNULL(CANCEL, 0) = 0
      GROUP BY LTRIM(RTRIM(ItemCode)), LTRIM(RTRIM(ItemDes))
      ORDER BY LTRIM(RTRIM(ItemDes))
    `);

  const headRow = headResult.recordset?.[0];
  const bill = headRow ? mapOpenBillRow(headRow) : null;

  const posLines = (linesResult.recordset ?? []).map((row) => ({
    itemCode: String(row.ItemCode ?? '').trim(),
    itemDes: String(row.ItemDes ?? '').trim(),
    quantity: billNumber(row.Qty),
    salesPrice: billNumber(row.SalesPrice),
    amount: Math.round(billNumber(row.Qty) * billNumber(row.SalesPrice) * 100) / 100,
    kotbot: String(row.KOTBOT ?? '').trim(),
    printedQty: billNumber(row.PrintedQty),
    remark: String(row.Remark ?? '').trim(),
    voidRemark: String(row.VoidRemark ?? '').trim(),
    time: row.LastTime ?? null,
    source: 'pos',
    editable: false,
  }));

  const posQtyByItem = new Map();
  posLines.forEach((line) => {
    posQtyByItem.set(line.itemCode, (posQtyByItem.get(line.itemCode) ?? 0) + line.quantity);
  });

  const cloudRows = await loadCloudLinesForTable(pool, tableNo);
  const pendingLines = [];
  cloudRows.forEach((row) => {
    const itemCode = String(row.ItemCode ?? '').trim();
    const cloudQty = billNumber(row.Qty);
    const billQty = posQtyByItem.get(itemCode) ?? 0;
    const pendingQty = Math.max(0, cloudQty - billQty);
    if (pendingQty <= 0) return;
    const salesPrice = billNumber(row.SalesPrice);
    pendingLines.push({
      itemCode,
      itemDes: String(row.ItemDes ?? '').trim() || itemCode,
      quantity: pendingQty,
      salesPrice,
      amount: Math.round(pendingQty * salesPrice * 100) / 100,
      remark: String(row.Remark ?? '').trim(),
      time: row.LastTime ?? null,
      source: 'app',
      editable: true,
    });
  });

  const posAmount = posLines.reduce((sum, line) => sum + line.amount, 0);
  const pendingAmount = pendingLines.reduce((sum, line) => sum + line.amount, 0);

  return {
    tableNo,
    bill,
    posLines,
    pendingLines,
    posAmount: Math.round(posAmount * 100) / 100,
    pendingAmount: Math.round(pendingAmount * 100) / 100,
    pendingQty: pendingLines.reduce((sum, line) => sum + line.quantity, 0),
  };
};

// A manager (user group 003) sees every open bill, always.
//
// Anyone else depends on Tbl_InvProfile.ShowMyOrdersOnly:
//   1 -> only the bills whose Tbl_HoldUps.StewId is their own user id
//   0 -> every open bill, the same list the manager gets
//
// The rule is applied here, on the server, so the app cannot widen its own view.
const MANAGER_GROUP_ID = '003';

const readBillViewer = (req) => {
  const header = (req.get && req.get('authorization')) || req.headers?.authorization || '';
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(header.slice(7).trim(), JWT_SECRET_KEY);
    if (!decoded || typeof decoded !== 'object') return null;
    return {
      userId: pickString(decoded.userId, 50) || '',
      groupId: pickString(decoded.groupId, 20) || '',
    };
  } catch (_) {
    return null;
  }
};

const readShowMyOrdersOnly = async (pool) => {
  try {
    const result = await pool.request().query(`
      SELECT TOP 1 CAST(ISNULL(ShowMyOrdersOnly, 0) AS INT) AS ShowMyOrdersOnly
      FROM dbo.Tbl_InvProfile WITH (NOLOCK)
    `);
    const value = result.recordset?.[0]?.ShowMyOrdersOnly;
    return Number(value ?? 0) === 1;
  } catch (error) {
    // Not being able to read the setting must never open the list up: a viewer
    // who is not a manager is then treated as "my orders only".
    console.log('[Bills] ShowMyOrdersOnly lookup failed, defaulting to mine only:', error?.message ?? error);
    return true;
  }
};

// The bill's owner is Tbl_HoldUps.StewId. A bill the POS opened without a
// steward has no owner, so it can only ever match a manager.
const OWNED_BY_SQL = `LTRIM(RTRIM(MAX(NULLIF(LTRIM(RTRIM(ISNULL(StewId, ''))), ''))))`;

// Every open bill, one row per table. ?waitMs=0 (default) answers immediately.
// A single cheap question: is there still a bill on this table?
// The bill list is read once when it opens, so a row can be minutes old by the
// time somebody taps it. This answers before the screen is opened.
app.get('/api/bills/exists/:tableNo', async (req, res) => {
  const viewer = readBillViewer(req);
  if (!viewer || !viewer.userId) {
    return res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      message: 'Your session has expired. Please sign in again.',
    });
  }

  const tableNo = String(req.params.tableNo ?? '').trim();
  if (!tableNo) return res.status(400).json({ ok: false, message: 'tableNo is required.' });

  try {
    const pool = await poolPromise;
    const state = await readBillState(pool, tableNo);
    let invoiceNo = null;
    if (state.billIsOpen) {
      const headResult = await pool.request()
        .input('TableNo', sql.NVarChar(50), tableNo)
        .query(`${OPEN_BILLS_SQL}
          HAVING LTRIM(RTRIM(TableNo)) = @TableNo
        `);
      const headRow = headResult.recordset?.[0];
      if (headRow) {
        const mapped = mapOpenBillRow(headRow);
        invoiceNo = mapped.invoiceNo;
      }
    }

    return res.json({
      ok: true,
      exists: state.billIsOpen,
      state: state.state,
      posRows: state.posRows,
      cloudRows: state.cloudRows,
      invoiceNo,
      lastTime: state.lastTime,
      fingerprint: state.billIsOpen ? billFingerprint(state, invoiceNo) : null,
    });
  } catch (error) {
    console.log('[Bills] exists check failed', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

app.get('/api/bills/open', async (req, res) => {
  // No valid session, no list. Answering with an empty list would look like
  // "there are no bills", which is a very different message.
  const viewer = readBillViewer(req);
  if (!viewer || !viewer.userId) {
    return res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      message: 'Your session has expired. Please sign in again.',
    });
  }

  try {
    const pool = await poolPromise;
    const isManager = viewer.groupId === MANAGER_GROUP_ID;
    const showMyOrdersOnly = isManager ? false : await readShowMyOrdersOnly(pool);
    const mineOnly = !isManager && showMyOrdersOnly;

    const request = pool.request();
    let sqlText = OPEN_BILLS_SQL;
    if (mineOnly) {
      request.input('ViewerUserId', sql.NVarChar(50), viewer.userId);
      sqlText += `
        HAVING ${OWNED_BY_SQL} = LTRIM(RTRIM(@ViewerUserId))
      `;
    }

    const result = await request.query(`${sqlText} ORDER BY MAX(TxnDate) DESC`);
    const bills = (result.recordset ?? [])
      .map(mapOpenBillRow)
      .filter((bill) => bill.tableNo);

    return res.json({
      ok: true,
      count: bills.length,
      scope: {
        mode: mineOnly ? 'mine' : 'all',
        isManager,
        showMyOrdersOnly,
      },
      bills,
    });
  } catch (error) {
    console.log('[Bills] open bill list failed', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

// One table's bill. Items come from Tbl_HoldUps (the real bill); lines the app
// added but the central system has not merged yet are returned separately as
// pendingLines, so the same dish is never listed twice.
//
// ?waitMs=<0..15000> makes the request wait for the POS merge instead of
// answering immediately: the caller asks once and holds the connection, rather
// than polling fifteen times while the customer-details popup is open.
// ?since=<epoch ms> only accepts rows written after that moment, so an older
// bill on the same table can never be mistaken for this order.
app.get('/api/bills/table/:tableNo', async (req, res) => {
  const tableNo = String(req.params.tableNo ?? '').trim();
  if (!tableNo) return res.status(400).json({ ok: false, message: 'tableNo is required.' });

  const requestedWait = Number(req.query.waitMs ?? 0);
  const waitMs = Number.isFinite(requestedWait) ? Math.min(15000, Math.max(0, Math.floor(requestedWait))) : 0;
  const requestedSince = Number(req.query.since ?? 0);
  const sinceMs = Number.isFinite(requestedSince) && requestedSince > 0 ? requestedSince : 0;
  // POS timestamps are Sri Lankan wall-clock values, so the threshold is built
  // the same way instead of comparing a UTC instant with a local datetime.
  const sinceLocal = sinceMs
    ? new Date(sinceMs + 330 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
    : '';

  const deadline = Date.now() + waitMs;
  try {
    const pool = await poolPromise;
    let snapshot = await loadTableBill(pool, tableNo);
    const state = await readBillState(pool, tableNo);
    const billIsOpen = state.billIsOpen;

    while (true) {
      const freshRows = sinceLocal
        ? snapshot.posLines.filter((line) => {
          if (!line.time) return false;
          const stamp = new Date(line.time);
          if (Number.isNaN(stamp.getTime())) return true;
          // Compare the same way SQL would: wall clock, to the second.
          const local = new Date(stamp.getTime() + 330 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
          return local >= sinceLocal;
        })
        : snapshot.posLines;

      const ready = freshRows.length > 0;
      const outOfTime = Date.now() >= deadline;
      if (ready || outOfTime) {
        return res.json({
          ok: true,
          ready,
          waitedMs: waitMs - Math.max(0, deadline - Date.now()),
          data: {
            tableNo,
            bill: snapshot.bill,
            billType: snapshot.bill?.billType ?? (snapshot.posLines.length ? 'pos' : null),
            invoiceNo: snapshot.bill?.invoiceNo ?? null,
            netTotal: snapshot.bill?.netTotal ?? null,
            orderMode: snapshot.bill?.orderMode ?? '',
            steward: snapshot.bill?.steward ?? '',
            pax: snapshot.bill?.pax ?? '',
            lastTime: snapshot.bill?.lastTime ?? null,
            posLines: snapshot.posLines,
            pendingLines: snapshot.pendingLines,
            posAmount: snapshot.posAmount,
            pendingAmount: snapshot.pendingAmount,
            pendingQty: snapshot.pendingQty,
            onBill: snapshot.posLines.length > 0,
            billIsOpen,
            billState: state.state,
            fingerprint: billIsOpen ? billFingerprint(state, snapshot.bill?.invoiceNo ?? null) : null,
          },
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      snapshot = await loadTableBill(pool, tableNo);
    }
  } catch (error) {
    console.log('[Bills] table bill failed', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});


// The same bill, shaped the way the app's bill screen already reads bills.
// Items come from Tbl_HoldUps (the real bill). Lines this app added that the
// central system has not merged yet are added on top as app lines, so the screen
// shows the complete order instead of dropping what was just confirmed.
// POS lines carry readOnly: true - the app can never change what the POS holds.
app.get('/api/bills/by-table/:tableNo', async (req, res) => {
  const tableNo = String(req.params.tableNo ?? '').trim();
  if (!tableNo) return res.status(400).json({ ok: false, message: 'tableNo is required.' });

  try {
    const pool = await poolPromise;
    const snapshot = await loadTableBill(pool, tableNo);
    const bill = snapshot.bill;
    const state = await readBillState(pool, tableNo);
    const billIsOpen = state.billIsOpen;

    // Pax, order type and the owning user live on the app side of the bill, so
    // they are read from Tbl_HoldUpsCloud exactly as they were before.
    let meta = null;
    try {
      const metaResult = await pool.request()
        .input('TableNo', sql.NVarChar(50), tableNo)
        .query(`
          SELECT
            MAX(NULLIF(h.LPax, 0))        AS LPax,
            MAX(NULLIF(h.FPax, 0))        AS FPax,
            MAX(NULLIF(LTRIM(RTRIM(h.TabelGrpID)), '')) AS TabelGrpID,
            MAX(NULLIF(LTRIM(RTRIM(h.UserID)), ''))     AS UserID,
            MAX(NULLIF(LTRIM(RTRIM(h.OrderType)), ''))  AS OrderType
          FROM dbo.Tbl_HoldUpsCloud h WITH (NOLOCK)
          WHERE LTRIM(RTRIM(h.TabelNo)) = @TableNo
            AND (h.IsPaid = 0 OR h.IsPaid IS NULL)
        `);
      meta = metaResult.recordset?.[0] ?? null;
    } catch (_) { meta = null; }

    const modeText = String(bill?.orderMode ?? '').toLowerCase();
    const orderType = String(meta?.OrderType ?? '').trim()
      || (modeText.includes('take') || modeText.includes('ta') ? 'TA' : 'DI');

    const paxText = String(bill?.pax ?? '').trim();
    const paxNumber = Number.parseInt(paxText.split(/[^0-9]/).filter(Boolean)[0] ?? '', 10);
    const lPax = Number(meta?.LPax ?? 0) || (Number.isFinite(paxNumber) ? paxNumber : 0);

    // One row per dish. A dish can be both on the POS bill and still pending
    // from the app (same item added twice), and listing it twice would look like
    // a mistake. The POS part is what cannot be touched; only the app part can.
    const itemMap = new Map();
    const addLine = (line, source) => {
      const code = String(line.itemCode ?? '').trim();
      if (!code) return;
      const quantity = billNumber(line.quantity);
      if (quantity <= 0) return;
      const existing = itemMap.get(code);
      if (existing) {
        existing.quantity = Math.round((existing.quantity + quantity) * 1000) / 1000;
        if (source === 'pos') {
          existing.posQty = Math.round((existing.posQty + quantity) * 1000) / 1000;
          existing.kotbot = existing.kotbot || line.kotbot || '';
        } else {
          existing.pendingQty = Math.round((existing.pendingQty + quantity) * 1000) / 1000;
        }
        if (line.remark && !existing.itemRemarks) existing.itemRemarks = line.remark;
        return;
      }
      itemMap.set(code, {
        menuItemCode: code,
        menuItmDes: line.itemDes || code,
        salesPrice: billNumber(line.salesPrice),
        quantity,
        posQty: source === 'pos' ? quantity : 0,
        pendingQty: source === 'app' ? quantity : 0,
        itemRemarks: line.remark || '',
        billSource: source,
        kotbot: source === 'pos' ? (line.kotbot || '') : '',
      });
    };

    snapshot.posLines.forEach((line) => addLine(line, 'pos'));
    snapshot.pendingLines.forEach((line) => addLine(line, 'app'));

    let items = Array.from(itemMap.values()).map((item) => ({
      ...item,
      // Every line is editable, including the ones the POS opened. `posQty` is
      // kept so the screen can say how much of the line the POS already holds.
      readOnly: false,
      lockedQty: 0,
    }));


    return res.json({
      ok: true,
      data: {
        tableNo,
        invoiceNo: bill?.invoiceNo ?? null,
        billType: bill?.billType ?? (snapshot.posLines.length ? 'pos' : null),
        lPax,
        fPax: Number(meta?.FPax ?? 0) || 0,
        tableGrpId: String(meta?.TabelGrpID ?? ''),
        userId: String(meta?.UserID ?? ''),
        orderType,
        isPaid: false,
        // Read straight from Tbl_HoldUps - the app never adds this up itself.
        billNetTotal: bill?.netTotal ?? null,
        posAmount: snapshot.posAmount,
        pendingAmount: snapshot.pendingAmount,
        pendingQty: snapshot.pendingQty,
        onBill: snapshot.posLines.length > 0,
        // Whether the bill still exists at all, and a value that changes when a
        // different bill appears on this table. The screen keeps both.
        billIsOpen,
        billState: state.state,
        fingerprint: billIsOpen ? billFingerprint(state, bill?.invoiceNo ?? null) : null,
        items,
      },
    });
  } catch (error) {
    console.log('[Bills] by-table failed', error?.message ?? error);
    return res.status(500).json({ ok: false, message: error?.message ?? String(error) });
  }
});

app.get('/api/unpaid-bills', getUnpaidBillsHandler);
app.get('/api/bill-items', getBillItemsHandler);
app.post('/api/pay-bill', payBillHandler);
app.post('/api/tables/status', updateTableStatusHandler);

app.get('/api/customer/:phone', async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request()
      .input('phone', sql.VarChar, req.params.phone)
      .query('SELECT CusName FROM Tbl_CustomerMaster WHERE RegTel = @phone');

    if (result.recordset.length > 0) {
      res.json({ exists: true, customerName: result.recordset[0].CusName });
    } else {
      res.json({ exists: false });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customer/save', async (req, res) => {
  const { RegTel, CusName, Rmks, CusBehaviour } = req.body;
  const cusBehaviourVal = (CusBehaviour !== undefined) ? parseInt(CusBehaviour) : 4;
  const regTelVal  = String(RegTel || '').trim().substring(0, 15);
  const cusNameVal = String(CusName || 'Guest').trim().substring(0, 200);
  const rmksVal    = String(Rmks || '').trim().substring(0, 400);
  const locCodeVal = '01';
  const txnTypeVal = 'CUS';

  try {
    const pool = await poolPromise;
    const checkResult = await pool.request()
      .input('RegTel', sql.Char(15), regTelVal)
      .query(`SELECT CusCode FROM Tbl_CustomerMaster WHERE LTRIM(RTRIM(RegTel)) = LTRIM(RTRIM(@RegTel))`);

    let finalCusCode = '';
    if (checkResult.recordset.length > 0) {
      finalCusCode = String(checkResult.recordset[0].CusCode).trim();
      await pool.request()
        .input('CusCode', sql.Char(10), finalCusCode)
        .input('CusName', sql.VarChar(200), cusNameVal)
        .input('Rmks',    sql.VarChar(400), rmksVal)
        .query(`UPDATE Tbl_CustomerMaster SET CusName = @CusName, Rmks = @Rmks WHERE CusCode = @CusCode`);
    } else {
      const txnResult = await pool.request()
        .input('LocCode', sql.VarChar(10), locCodeVal)
        .input('TxnType', sql.VarChar(10), txnTypeVal)
        .query(`SELECT Prefix, TxnNo FROM Tbl_TxnNumbers WHERE LocCode = @LocCode AND TxnType = @TxnType AND Enable = '1'`);

      if (txnResult.recordset.length > 0) {
        const row = txnResult.recordset[0];
        const prefix = String(row.Prefix || '').trim();
        const nextNo = Number(row.TxnNo);
        finalCusCode = (prefix + String(nextNo).padStart(6, '0')).substring(0, 10);

        await pool.request()
          .input('LocCode', sql.VarChar(10), locCodeVal)
          .input('TxnType', sql.VarChar(10), txnTypeVal)
          .input('NextNo', sql.Float, nextNo + 1)
          .query(`UPDATE Tbl_TxnNumbers SET TxnNo = @NextNo WHERE LocCode = @LocCode AND TxnType = @TxnType`);
      } else {
        finalCusCode = ('A' + Date.now().toString().slice(-9)).substring(0, 10);
      }

      await pool.request()
        .input('LocCode',  sql.Char(10),     locCodeVal)
        .input('CusCode',  sql.Char(10),     finalCusCode)
        .input('CusName',  sql.VarChar(200), cusNameVal)
        .input('RegTel',   sql.Char(15),     regTelVal)
        .input('Rmks',     sql.VarChar(400), rmksVal)
        .input('CusBehaviour', sql.Int,          cusBehaviourVal)
        .query(`
          INSERT INTO Tbl_CustomerMaster (
            LocCode, CusCode, CusName, CusAdd1, CusAdd2, CusAdd3, CusAdd4,
            RegTel, DelRefNo, CusEmail, CusWeb, Enable, CreditCustomer,
            CreditLimit, UsedCredit, Rmks, LoyalCus, CreatedBy, CreateDateTime,
            DeleveryCustomer, DisPre, AllowComplimentry, voiceprompt, notice,
            CusBehaviour, BlackList, BlackListRemarks
          )
          VALUES (
            @LocCode, @CusCode, @CusName, '', '', '', '',
            @RegTel, @RegTel, '', '', 1, 0,
            0, 0, @Rmks, 0, 'System', GETDATE(),
            0, 0, 0, '', '',
            @CusBehaviour, 0, ''
          )`);
    }
    res.json({ success: true, message: "Customer saved successfully.", cusCode: finalCusCode });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/user-groups', async (req, res) => {
  try {
    const pool = await sql.connect(dbConfig);
    const result = await pool.request().query(`
      SELECT GroupId, GroupDes
      FROM Tbl_UserGroups
      WHERE GroupDes IS NOT NULL
    `);
    res.json({ success: true, data: result.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/user-floor-access/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId) {
      return res.status(400).json({ assignedFloors: [] });
    }
    const pool = await poolPromise;
    const assignedFloors = await getAssignedFloorsForUser(pool, userId);
    return res.json({ assignedFloors });
  } catch (error) {
    console.error('[user-floor-access GET]', error);
    return res.status(500).json({ assignedFloors: [] });
  }
});

app.get('/api/auth/workers', async (req, res) => {
  try {
    const pool = await poolPromise;

    const result = await pool.request().query(`
      SELECT
        UserId,
        UserName,
        LoginName,
        ContNo,
        GroupId,
        Enable
      FROM Tbl_UserDetails
    `);

    const floorResult = await pool.request().query(`
      SELECT DISTINCT
        RTRIM(LTRIM(CAST(a.UserId AS NVARCHAR(50)))) AS UserId,
        RTRIM(LTRIM(a.FloorName)) AS GroupName
      FROM Tbl_TableGroupAccess a
      WHERE a.FloorName IS NOT NULL AND LTRIM(RTRIM(a.FloorName)) != ''
    `);

    const floorsByUser = {};
    floorResult.recordset.forEach((row) => {
      const key = String(row.UserId);
      if (!floorsByUser[key]) floorsByUser[key] = [];
      floorsByUser[key].push(row.GroupName);
    });

    const workers = result.recordset.map((w) => ({
      ...w,
      assignedFloors: floorsByUser[String(w.UserId)] || [],
    }));

    return res.json(workers);
  } catch (error) {
    return res.status(500).json({ message: 'Server error fetching workers', error: error.message });
  }
});

app.get('/api/table-groups', async (req, res) => {
  try {
    const pool = await poolPromise;
    const result = await pool.request().query(`
      SELECT GroupId, GroupName
      FROM Tbl_TableGroup
      WHERE GroupName IS NOT NULL
      ORDER BY GroupName
    `);
    return res.json({ success: true, data: result.recordset });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});


app.post('/api/user-floor-access/save', async (req, res) => {
  const body = req.body || {};
  const targetUserId = pickString(body.UserId ?? body.userId, 50);
  const assignedBy = pickString(body.AssignedBy ?? body.assignedBy ?? getBearerUserId(req, 'SYSTEM'), 50) || 'SYSTEM';
  const incomingGroupIds = Array.isArray(body.TableGroupIds) ? body.TableGroupIds : [];
  const tableGroupIds = [...new Set(incomingGroupIds.map((id) => pickString(id, 50)).filter(Boolean))];

  if (!targetUserId || tableGroupIds.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'UserId and TableGroupIds array are required.',
    });
  }

  const isNumericSqlType = (dataType) =>
    ['int', 'bigint', 'smallint', 'tinyint', 'numeric', 'decimal', 'money', 'smallmoney'].includes(String(dataType || '').toLowerCase());

  const makeColumnInput = (request, inputName, dataType, value) => {
    const normalizedType = String(dataType || '').toLowerCase();
    if (normalizedType === 'bigint') return request.input(inputName, sql.BigInt, value);
    if (normalizedType === 'int') return request.input(inputName, sql.Int, value);
    if (normalizedType === 'smallint') return request.input(inputName, sql.SmallInt, value);
    if (normalizedType === 'tinyint') return request.input(inputName, sql.TinyInt, value);
    if (normalizedType === 'bit') return request.input(inputName, sql.Bit, Boolean(value));
    if (normalizedType === 'money' || normalizedType === 'smallmoney') return request.input(inputName, sql.Money, value);
    if (normalizedType === 'numeric' || normalizedType === 'decimal') return request.input(inputName, sql.Decimal(18, 0), value);
    return request.input(inputName, sql.NVarChar(50), String(value));
  };

  try {
    const pool = await poolPromise;
    const transaction = new sql.Transaction(pool);

    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    try {
      const metaReq = new sql.Request(transaction);
      const metaResult = await metaReq.query(`
        SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = 'dbo'
          AND (
            (TABLE_NAME = 'Tbl_TableGroupAccess' AND COLUMN_NAME IN ('UserId', 'TableGroupId', 'AssignedBy'))
            OR (TABLE_NAME = 'Tbl_UserDetails' AND COLUMN_NAME = 'UserId')
            OR (TABLE_NAME = 'Tbl_TableGroup' AND COLUMN_NAME = 'GroupId')
          )
      `);

      const columnTypes = {};
      for (const row of metaResult.recordset) {
        columnTypes[`${row.TABLE_NAME}.${row.COLUMN_NAME}`] = String(row.DATA_TYPE || '').toLowerCase();
      }

      const accessUserIdType = columnTypes['Tbl_TableGroupAccess.UserId'] || 'nvarchar';
      const accessGroupIdType = columnTypes['Tbl_TableGroupAccess.TableGroupId'] || 'nvarchar';
      const accessAssignedByType = columnTypes['Tbl_TableGroupAccess.AssignedBy'] || 'nvarchar';

      const targetUserIdIsNumeric = /^-?\d+$/.test(targetUserId);
      if (isNumericSqlType(accessUserIdType) && !targetUserIdIsNumeric) {
        throw new Error(`UserId column expects a numeric value, but received '${targetUserId}'.`);
      }

      const numericGroupIds = tableGroupIds.filter((groupId) => /^-?\d+$/.test(groupId));
      if (isNumericSqlType(accessGroupIdType) && numericGroupIds.length !== tableGroupIds.length) {
        throw new Error('One or more TableGroupIds are not numeric while the database column expects numeric values.');
      }

      const userExistsReq = new sql.Request(transaction);
      userExistsReq.input('UserId', sql.NVarChar(50), targetUserId);
      const userExistsResult = await userExistsReq.query(`
        SELECT TOP 1 1 AS found
        FROM dbo.Tbl_UserDetails WITH (UPDLOCK, HOLDLOCK)
        WHERE RTRIM(LTRIM(CAST(UserId AS NVARCHAR(50)))) = RTRIM(LTRIM(@UserId))
      `);

      if (userExistsResult.recordset.length === 0) {
        throw new Error(`Target user not found: ${targetUserId}`);
      }

      const validatedGroups = [];
      for (const groupId of tableGroupIds) {
        const groupReq = new sql.Request(transaction);
        groupReq.input('GroupId', sql.NVarChar(50), groupId);
        const groupResult = await groupReq.query(`
          SELECT TOP 1 GroupId, GroupName
          FROM dbo.Tbl_TableGroup WITH (UPDLOCK, HOLDLOCK)
          WHERE RTRIM(LTRIM(CAST(GroupId AS NVARCHAR(50)))) = RTRIM(LTRIM(@GroupId))
        `);

        if (groupResult.recordset.length === 0) {
          throw new Error(`Invalid floor group id: ${groupId}`);
        }

        validatedGroups.push({
          GroupId: String(groupResult.recordset[0].GroupId).trim(),
          GroupName: String(groupResult.recordset[0].GroupName ?? '').trim(),
        });
      }

      const deleteReq = new sql.Request(transaction);
      makeColumnInput(deleteReq, 'UserId', accessUserIdType, targetUserIdIsNumeric ? Number(targetUserId) : targetUserId);
      await deleteReq.query(`
        DELETE FROM dbo.Tbl_TableGroupAccess
        WHERE RTRIM(LTRIM(CAST(UserId AS NVARCHAR(50)))) = RTRIM(LTRIM(@UserId))
      `);

      for (const group of validatedGroups) {
        const insertReq = new sql.Request(transaction);
        makeColumnInput(insertReq, 'UserId', accessUserIdType, targetUserIdIsNumeric ? Number(targetUserId) : targetUserId);
        makeColumnInput(insertReq, 'TableGroupId', accessGroupIdType, /^-?\d+$/.test(group.GroupId) ? Number(group.GroupId) : group.GroupId);
        makeColumnInput(insertReq, 'FloorName', 'nvarchar', group.GroupName);
        makeColumnInput(insertReq, 'AssignedBy', accessAssignedByType, assignedBy);

        await insertReq.query(`
          INSERT INTO dbo.Tbl_TableGroupAccess (UserId, TableGroupId, FloorName, AssignedBy)
          VALUES (@UserId, @TableGroupId, @FloorName, @AssignedBy)
        `);
      }

      await transaction.commit();

      return res.json({
        success: true,
        message: 'Floor access updated successfully!',
        data: {
          UserId: targetUserId,
          TableGroupIds: validatedGroups.map((group) => group.GroupId),
        },
      });
    } catch (error) {
      try { await transaction.rollback(); } catch (_) {}
      console.error('Error saving floor access:', error);

      const message = error.message || 'Server error saving floor access';
      if (message.startsWith('Target user not found')) {
        return res.status(404).json({ success: false, message });
      }
      if (
        message.startsWith('Invalid floor group id')
        || message.includes('expects a numeric value')
        || message.includes('not numeric while the database column expects numeric values')
      ) {
        return res.status(400).json({ success: false, message });
      }

      return res.status(500).json({
        success: false,
        message,
      });
    }
  } catch (error) {
    console.error('Error saving floor access:', error);
    return res.status(500).json({ success: false, message: 'Server error saving floor access', error: error.message });
  }
});


app.post('/api/devices/check-in', async (req, res) => {
  const { deviceId, locCode, userId: requestedUserId, forceSwitch } = req.body;
  const resolvedLocCode = String(locCode || '1').trim();
  const requestedUser = String(requestedUserId ?? '').trim().slice(0, 10);
  const shouldForceSwitch = forceSwitch === true;

  console.log(`[Backend] Received device verification request for ID: ${deviceId}, locCode: ${resolvedLocCode}`);

  if (!deviceId) {
    return res.status(400).json({ allowed: false, message: "Device ID is required." });
  }

  try {
    const pool = await poolPromise;

    // User assignment is accepted only after successful authentication. The
    // Android/iOS device ID is stored in Warkstation, not in a separate
    // DeviceID column in this table definition.
    let authenticatedUser = '';
    if (requestedUser) {
      authenticatedUser = getBearerUserInfo(req, '').userId;
      if (!authenticatedUser || authenticatedUser !== requestedUser) {
        return res.status(401).json({ allowed: false, message: 'Authenticated user does not match the workstation assignment.' });
      }
    }

    const checkResult = await pool.request()
      .input('deviceId', sql.VarChar, deviceId)
      .query(`
        SELECT Warkstation, IsApproved, LocCode, KDUOrBDU, UserID
        FROM Tbl_Warkstation
        WHERE Warkstation = @deviceId
      `);

    const rows = checkResult.recordset;

    if (rows.length > 0) {
      const device = rows[0];

      if (device.IsApproved === 1 || device.IsApproved === true || device.IsApproved === '1') {
        const deviceLocCode = String(device.LocCode || resolvedLocCode || '1').trim();

        // One workstation, one account. If somebody else is still signed in
        // here, the caller has to confirm the takeover first. Deliberately no
        // names, user IDs or device IDs are returned — the prompt stays generic.
        const occupantUserId = String(device.UserID ?? '').trim();
        const workstationTaken = Boolean(authenticatedUser)
          && Boolean(occupantUserId)
          && occupantUserId !== authenticatedUser;
        if (workstationTaken && !shouldForceSwitch) {
          console.log(`[Backend] Device ${deviceId} is already signed in by another account; confirmation required.`);
          return res.status(409).json({
            allowed: false,
            status: 'device-in-use',
            message: 'This workstation is already signed in with another account.',
          });
        }

        if (authenticatedUser) {
          const assignmentTransaction = new sql.Transaction(pool);
          await assignmentTransaction.begin();
          try {
            const currentAssignment = await new sql.Request(assignmentTransaction)
              .input('UserID', sql.VarChar(10), authenticatedUser)
              .input('DeviceId', sql.VarChar(50), deviceId)
              .query(`
                SELECT TOP (1) LTRIM(RTRIM(Warkstation)) AS DeviceId
                FROM dbo.Tbl_Warkstation WITH (UPDLOCK, HOLDLOCK)
                WHERE LTRIM(RTRIM(ISNULL(UserID, ''))) = @UserID
                  AND LTRIM(RTRIM(Warkstation)) <> @DeviceId
                  AND ISNULL(IsApproved, 0) = 1
              `);
            const previousDeviceId = String(currentAssignment.recordset?.[0]?.DeviceId ?? '').trim();
            if (previousDeviceId && !shouldForceSwitch) {
              await assignmentTransaction.rollback();
              // Same rule as above: the prompt never reveals the other device,
              // its station or the account — only that a sign-in exists.
              return res.status(409).json({
                allowed: false,
                status: 'session-conflict',
                message: 'This account is already signed in on another device.',
              });
            }

            // A steward is mapped to the one device on which they most recently
            // authenticated. This makes KDS notifications unambiguous.
            await new sql.Request(assignmentTransaction)
              .input('UserID', sql.VarChar(10), authenticatedUser)
              .input('DeviceId', sql.VarChar(50), deviceId)
              .query(`
                UPDATE dbo.Tbl_Warkstation
                SET UserID = NULL
                WHERE LTRIM(RTRIM(ISNULL(UserID, ''))) = @UserID
                  AND LTRIM(RTRIM(Warkstation)) <> @DeviceId;

                UPDATE dbo.Tbl_Warkstation
                SET UserID = @UserID
                WHERE LTRIM(RTRIM(Warkstation)) = @DeviceId
                  AND ISNULL(IsApproved, 0) = 1;
              `);
            await assignmentTransaction.commit();
          } catch (assignmentError) {
            try { await assignmentTransaction.rollback(); } catch (_) {}
            throw assignmentError;
          }
        }
        console.log(`[Backend] Device ${deviceId} is APPROVED. LocCode: ${deviceLocCode}, UserID: ${authenticatedUser || '(not supplied)'}`);
        return res.json({
          allowed: true,
          status: "approved",
          locCode: deviceLocCode,
          userId: authenticatedUser || null,
          stationType: String(device.KDUOrBDU ?? '').trim().toUpperCase().slice(0, 1) || null,
        });
      } else {
        console.log(`[Backend] Device ${deviceId} is PENDING approval.`);
        return res.json({ allowed: false, status: "pending", deviceId: deviceId });
      }
    }

    console.log(`[Backend] First time device detected. Inserting default config for ID: ${deviceId}, locCode: ${resolvedLocCode}`);

    await pool.request()
      .input('deviceId', sql.VarChar, deviceId)
      .input('locCode', sql.VarChar, resolvedLocCode)
      .query(`
        INSERT INTO Tbl_Warkstation (
          Warkstation, LocCode, DirectPrinting, CrystalPrinting, PrinterPort,
          KOTPrinter, BOTPrinter, OthPrinter, KOTBOTAct, KOTFONTSIZE,
          BOTFONTSIZE, KOTSLIPFROMBILLPRINTER, BOTSLIPFROMBILLPRINTER, OTHSLIPFROMBILLPRINTER, CrysPrintView,
          OTHFONTSIZE, ColumnSize, LeftColumnWidth, OrderNoFontSize, TablNoFontSize,
          OrderNoFontBold, TablNoFontBold, SwipeEnable, OrderCounter, LoadItemsSeparately,
          DisplayEnable, DisplayPort, MessagingEnable, MessagingPort, FrontFontName,
          FrontFontBoldYN, FrontFontSize, FrontFontColour, DefaultLoading, ShowMyOrdersOnly,
          CusSlipEnable, DeliveryEnable, DocutSlipEnable, PickUpEnable, Bay1Printer,
          Bay2Printer, Bay3Printer, Bay4Printer, HeapPrinter, BAY1FONTSIZE,
          BAY2FONTSIZE, BAY3FONTSIZE, BAY4FONTSIZE, BAY5FONTSIZE, HeapFONTSIZE,
          Bay5Printer, ProIncOrders, IsApproved
        ) VALUES (
          @deviceId, @locCode, 0, 0, '0',
          '0', '0', '0', 0, 0,
          0, 0, 0, 0, 0,
          0, 0, 0, 0, 0,
          0, 0, 'N', 'N', 'N',
          0, 0, 0, 0, ' ',
          0, 0, 0, 'DI', 0,
          0, 0, 0, 0, '0',
          '0', '0', '0', '0', 0,
          0, 0, 0, 0, 0,
          ' ', 0, 0
        )
      `);

    return res.json({ allowed: false, status: "pending", deviceId: deviceId });

  } catch (error) {
    console.error("[Backend Error] Device registration failed:", error);
    return res.status(500).json({ error: "Internal server database error.", message: error.message });
  }
});

// ─── Workstation ownership ──────────────────────────────────────────────────
// Logout releases the workstation: the device keeps its approval, but the
// account binding is cleared so the next steward is not asked to take over a
// session that has already ended. Only the caller's own binding is removed.
app.post('/api/devices/release', async (req, res) => {
  const deviceId = String(req.body?.deviceId ?? '').trim();
  if (!deviceId) return res.status(400).json({ ok: false, message: 'Device ID is required.' });

  try {
    const { userId } = getBearerUserInfo(req, '');
    if (!userId) return res.status(401).json({ ok: false, message: 'Sign in again to release this workstation.' });

    const pool = await poolPromise;
    await pool.request()
      .input('DeviceId', sql.VarChar(50), deviceId)
      .input('UserID', sql.VarChar(10), String(userId).trim().slice(0, 10))
      .query(`
        UPDATE dbo.Tbl_Warkstation
        SET UserID = NULL
        WHERE LTRIM(RTRIM(Warkstation)) = @DeviceId
          AND LTRIM(RTRIM(ISNULL(UserID, ''))) = @UserID
      `);
    console.log(`[Backend] Device ${deviceId} released by ${userId}.`);
    return res.json({ ok: true });
  } catch (error) {
    console.log('[Backend] device release failed', error?.message ?? error);
    return res.status(500).json({ ok: false, message: 'Unable to release this workstation.' });
  }
});

// Lightweight ownership probe for the signed-in app. `owned: false` means the
// sign-in was taken over elsewhere (or the workstation was unapproved), and the
// app must return to the login screen. Nothing identifying is returned.
app.get('/api/devices/session-status', async (req, res) => {
  const deviceId = String(req.query.deviceId ?? '').trim();
  if (!deviceId) return res.status(400).json({ ok: false, message: 'Device ID is required.' });

  try {
    const { userId } = getBearerUserInfo(req, '');
    if (!userId) return res.status(401).json({ ok: false, message: 'Sign in again.' });

    const pool = await poolPromise;
    const result = await pool.request()
      .input('DeviceId', sql.VarChar(50), deviceId)
      .query(`
        SELECT TOP (1)
          ISNULL(IsApproved, 0) AS IsApproved,
          LTRIM(RTRIM(ISNULL(UserID, ''))) AS UserID
        FROM dbo.Tbl_Warkstation WITH (NOLOCK)
        WHERE LTRIM(RTRIM(Warkstation)) = @DeviceId
      `);
    const row = result.recordset?.[0];
    // A device that is not registered yet keeps its session: the login flow is
    // the only place allowed to decide that.
    if (!row) return res.json({ ok: true, data: { owned: true } });

    const approved = row.IsApproved === 1 || row.IsApproved === true || row.IsApproved === '1';
    const boundUser = String(row.UserID ?? '').trim();
    // Empty binding never logs anyone out (it can simply mean the workstation
    // was released); only a different account or a revoked approval does.
    const owned = approved && (!boundUser || boundUser === String(userId).trim());
    return res.json({ ok: true, data: { owned } });
  } catch (error) {
    console.log('[Backend] session status failed', error?.message ?? error);
    // Never log a steward out because of a server-side hiccup.
    return res.json({ ok: true, data: { owned: true } });
  }
});

// ─── Deadlock retry (SQL Server 1205 / 1204) ────────────────────────────────
// Two writers can still meet on the same invoice (a second device, the POS
// desktop app, a trigger). When SQL Server picks our session as the deadlock
// victim the whole transaction is rolled back, so the handler answers 500 with
// "... was deadlocked ... and has been chosen as the deadlock victim. Rerun the
// transaction." — that is exactly the case SQL Server tells us to retry.
//
// The handler is re-invoked from the start, which means it builds a NEW
// sql.Transaction and new requests; a rolled-back transaction object must never
// be reused. Only 1205/1204 is retried — a PK violation or a timeout is a real
// error and retrying it could duplicate work.
const DEADLOCK_RETRY_DELAYS_MS = [100, 300, 700];

const isDeadlockFailure = (statusCode, body) => {
  if (!statusCode || statusCode < 500) return false;
  let message = '';
  try {
    message = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  } catch (_) {
    message = String(body ?? '');
  }
  return /deadlock|\b1205\b|\b1204\b/i.test(message);
};

// Collects res.status()/res.json() so a failed attempt can be thrown away
// instead of being flushed to the client before we decide to retry.
const createBufferedResponse = (realRes) => {
  const state = { statusCode: 200, headers: {}, body: undefined, sent: false };
  const capture = {
    status(code) { state.statusCode = code; return capture; },
    setHeader(name, value) { state.headers[name] = value; return capture; },
    set(name, value) { state.headers[name] = value; return capture; },
    header(name, value) { state.headers[name] = value; return capture; },
    json(payload) { state.body = payload; state.sent = true; return capture; },
    send(payload) { state.body = payload; state.sent = true; return capture; },
    end(payload) {
      if (payload !== undefined) state.body = payload;
      state.sent = true;
      return capture;
    },
  };
  const flush = () => {
    if (realRes.headersSent) return;
    Object.entries(state.headers).forEach(([name, value]) => {
      try { realRes.setHeader(name, value); } catch (_) {}
    });
    realRes.status(state.statusCode);
    if (state.body === undefined) realRes.end();
    else realRes.json(state.body);
  };
  return { res: capture, state, flush };
};

const withDeadlockRetry = (handler, label) => async (req, res) => {
  const maxAttempts = DEADLOCK_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const capture = createBufferedResponse(res);
    try {
      await handler(req, capture.res);
    } catch (unhandled) {
      // The handlers answer their own errors; this is only a last resort so a
      // rejection can never leave the request hanging.
      capture.res.status(500).json({
        ok: false,
        success: false,
        message: unhandled?.message || 'Request failed.',
      });
    }

    const retry = isDeadlockFailure(capture.state.statusCode, capture.state.body);
    if (!retry || attempt === maxAttempts) {
      if (retry) {
        console.log(`[deadlock-retry] ${label} still deadlocking after ${maxAttempts} attempts`);
      }
      capture.flush();
      return;
    }

    const delay = DEADLOCK_RETRY_DELAYS_MS[attempt - 1];
    console.log(`[deadlock-retry] ${label} attempt ${attempt}/${maxAttempts} was the deadlock victim — retrying in ${delay}ms`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
};

app.post('/api/orders/confirm-cart', confirmCartHandler);
app.post('/api/cart/confirm', confirmCartHandler);
app.post('/api/confirm-cart', confirmCartHandler);
app.post('/api/billing/add-item', withDeadlockRetry(billingAddItemHandler, 'add-billing-item'));
app.post('/api/add-billing-item', withDeadlockRetry(billingAddItemHandler, 'add-billing-item'));
app.post('/api/billing/remove-item', withDeadlockRetry(billingRemoveItemHandler, 'remove-billing-item'));
app.post('/api/remove-billing-item', withDeadlockRetry(billingRemoveItemHandler, 'remove-billing-item'));
app.get('/api/billing/active-items', getActiveBillItemsHandler);
app.get('/api/billing/print-snapshot', require('./printBills').createHandler({sql,getPool:()=>poolPromise,authorize:req=>getBearerUserInfo(req,'').authenticated===true}));

const PORT = sysConfig.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on 0.0.0.0:${PORT}`);
});
// ─── AI REPORT ROUTER ────────────────────────────────────────────────────────
// require AFTER app.listen so sysConfig is fully loaded before inject
const { router: aiReportRouter, setPool, setConfig } = require('./routes/aiReport');
setPool(() => poolPromise);   // pool function inject
setConfig(sysConfig);          // GROQ_API_KEY inject (no circular import)
app.use('/api', aiReportRouter);

// Last-resort API error boundary: log internals, never return SQL/stack details.
app.use('/api', (error,req,res,next) => {
  console.error('[Unhandled API error]',error);
  if(res.headersSent)return next(error);
  return res.status(500).json({ok:false,message:publicErrors.fallback});
});
