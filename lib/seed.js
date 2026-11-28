const { getSettings } = require('./db');

const FIRST_NAMES = [
  'Oliver', 'Amelia', 'George', 'Isla', 'Arthur', 'Ava', 'Noah', 'Mia', 'Leo', 'Lily',
  'Harry', 'Sophie', 'Charlie', 'Grace', 'Jack', 'Freya', 'Alfie', 'Poppy', 'Freddie', 'Daisy',
  'Oscar', 'Ella', 'Theo', 'Evie', 'Henry', 'Ruby', 'Archie', 'Emily', 'Teddy', 'Florence',
  'Jacob', 'Willow', 'Thomas', 'Chloe', 'Lucas', 'Sienna', 'Max', 'Hannah', 'Edward', 'Phoebe',
  'James', 'Charlotte', 'William', 'Rosie', 'Isaac', 'Matilda', 'Sebastian', 'Clara', 'Samuel', 'Molly',
  'Benjamin', 'Evelyn', 'Alexander', 'Jessica', 'Daniel', 'Alice', 'Ethan', 'Scarlett', 'Logan', 'Harper',
  'Harrison', 'Beatrice', 'Reuben', 'Niamh', 'Jude', 'Eleanor', 'Toby', 'Imogen', 'Rory', 'Maisie',
  'Caleb', 'Ivy', 'Zachary', 'Elsie', 'Nathan', 'Lottie', 'Luke', 'Martha', 'Adam', 'Esme',
  'Callum', 'Georgia', 'Liam', 'Amber', 'Dylan', 'Holly', 'Owen', 'Harriet', 'Ryan', 'Lucy',
  'Connor', 'Bella', 'Jake', 'Zoe', 'Matthew', 'Megan', 'Elliot', 'Summer', 'Joshua', 'Abigail',
];

const LAST_NAMES = [
  'Barker', 'Pawsley', 'Bennett', 'Fletcher', 'Harrison', 'Whitaker', 'Pearson', 'Shaw', 'Reynolds', 'Atkinson',
  'Marshall', 'Gallagher', 'Foster', 'Chapman', 'Dawson', 'Hunter', 'Simpson', 'Bates', 'Holmes', 'Walsh',
  'Murray', 'Harper', 'Palmer', 'Grant', 'Ellis', 'Bradley', 'Knight', 'Pearce', 'Spencer', 'Howard',
  'Morgan', 'Russell', 'Fox', 'Barnes', 'Hayes', 'Henderson', 'Kerr', 'Webb', 'Porter', 'Mason',
  'Brooks', 'Reid', 'Gibson', 'Armstrong', 'Cunningham', 'Lloyd', 'Dixon', 'Wallace', 'West', 'Cole',
  'Taylor', 'Wright', 'Walker', 'Robinson', 'Thompson', 'White', 'Hughes', 'Edwards', 'Green', 'Hall',
  'Clarke', 'Jackson', 'Wood', 'Turner', 'Martin', 'Cooper', 'Hill', 'Ward', 'Morris', 'Moore',
  'Clark', 'Lee', 'King', 'Baker', 'Harris', 'Lewis', 'Young', 'Allen', 'Scott', 'Adams',
  'Campbell', 'Mitchell', 'Carter', 'Phillips', 'Evans', 'Parker', 'Collins', 'Stewart', 'Murphy', 'Cook',
  'Rogers', 'Bell', 'Bailey', 'Richardson', 'Cox', 'Gray', 'Watson', 'Price', 'Sanders', 'Powell',
];

const STREETS = [
  'Oak Lane', 'Meadow View', 'High Street', 'Mill Road', 'Station Road',
  'Church Street', 'Park Avenue', 'Willow Close', 'Victoria Road', 'Briar Way',
  'Chestnut Drive', 'Acorn Court', 'Clover Terrace', 'Maple Gardens', 'Woodland Rise',
  'Spinney Hill', 'Brookside Way', 'Hawthorn Crescent', 'Sycamore Close', 'Orchard Walk',
  'Linden Grove', 'Beechwood Avenue', 'Elmfield Road', 'Cedar Close', 'Rowan Drive',
];

const TOWNS = [
  'Brampton', 'Oakham', 'Market Harborough', 'Stamford', 'Uppingham',
  'Melton Mowbray', 'Kettering', 'Oundle', 'Corby', 'Grantham',
  'Loughborough', 'Hinckley', 'Lutterworth', 'Wigston', 'Syston',
];

const PET_NOTES = [
  'Golden Retriever "Barnaby"',
  'Two rescue tabbies',
  'Cockapoo puppy "Milo"',
  'Labrador "Biscuit"',
  '3 Budgies & a rabbit',
  'Border Collie "Pip"',
  'Maine Coon "Socks"',
  'Dachshund "Frankie"',
  'Spaniel "Ruby"',
  'French Bulldog "Hugo"',
  'German Shepherd "Rex"',
  '2 Guinea Pigs & Hamster',
  'Beagle "Poppy"',
  'Siamese Cat "Luna"',
  'Working Cocker "Teddy"',
  'Tortoise & Tropical Fish',
];

const PURCHASE_ITEMS = [
  'Complete Dog Food 12kg',
  'Grain-Free Cat Pouches (24pk)',
  'Natural Dog Biscuits & Chews',
  'Clumping Cat Litter 20L',
  'Puppy Starter Bundle',
  'Wild Bird Seed 10kg & Feeder',
  'Flea & Tick Spot-On Treatment',
  'Plush Rope Toy & Tennis Balls',
  'Salmon Oil & Joint Supplement',
  'Rabbit Hay, Nuggets & Bedding',
  'Dental Sticks & Training Treats',
  'Waterproof Dog Coat & Lead',
  'Senior Cat Dry Food 4kg',
  'Grooming Brush & Oatmeal Shampoo',
  'Treats Tin & Poop Bags',
];

function createRng(seed = 20261128) {
  let state = seed >>> 0;
  return function next() {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function seedTestCustomers(db, { force = false, count = 7000 } = {}) {
  const settings = getSettings(db);
  if (!force && settings.seeded_once === '1') {
    return { seeded: false, reason: 'already_seeded_once' };
  }

  const defaultPercent = Number(settings.default_reward_percent || 5);
  const rng = createRng(70001028);
  const nowMs = Date.now();
  const tenYearsMs = 3650 * 24 * 60 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;

  db.exec('BEGIN');
  try {
    // Only ever replace test customers; preserve real customers
    db.prepare('DELETE FROM customers WHERE is_test = 1').run();

    const insertCustomer = db.prepare(
      `INSERT INTO customers (
        name, phone, address, card_number, notes,
        rewards_balance_pence, custom_reward_percent, is_test, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        customer_id, type, purchase_amount_pence, reward_percent_applied,
        reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let createdCustomers = 0;
    let createdTransactions = 0;

    for (let i = 0; i < count; i++) {
      const firstName = FIRST_NAMES[i % FIRST_NAMES.length];
      const lastName = LAST_NAMES[(Math.floor(i / FIRST_NAMES.length) * 13 + i * 7 + 3) % LAST_NAMES.length];
      const fullName = `${firstName} ${lastName}`;

      const phoneNum = String(100000 + ((i * 7919 + Math.floor(rng() * 8000)) % 899999));
      const phonePrefix = `07${400 + (i % 550)}`;
      const phone = `${phonePrefix} ${phoneNum.slice(0, 3)} ${phoneNum.slice(3)}`;

      const houseNo = 1 + ((i * 17 + Math.floor(rng() * 11)) % 220);
      const street = STREETS[(i * 3 + Math.floor(rng() * 5)) % STREETS.length];
      const town = TOWNS[(i * 5 + Math.floor(rng() * 3)) % TOWNS.length];
      const postcode = `LE${10 + (i % 9)} ${1 + (i % 8)}${String.fromCharCode(65 + (i % 20))}${String.fromCharCode(65 + ((i * 5) % 20))}`;
      const address = `${houseNo} ${street}, ${town}, ${postcode}`;

      // Give ~70% of customers loyalty cards (CK-10001 ..)
      const cardNumber = i % 10 < 7 ? `CK-${10001 + i}` : '';
      const notes = PET_NOTES[i % PET_NOTES.length];

      // ~4% VIP / breeder custom reward rate
      let customPercent = null;
      if (i % 45 === 1) customPercent = 7.5;
      else if (i % 70 === 5) customPercent = 10;

      const effectivePercent = customPercent !== null ? customPercent : defaultPercent;

      // Customer Since spread evenly across all 10 years (0 .. 3650 days ago)
      const bucketYears = (i % 10);
      const minDaysAgo = bucketYears * 365;
      const joinDaysAgo = Math.min(3650, Math.max(14, minDaysAgo + Math.floor(rng() * 365)));
      const joinMs = nowMs - joinDaysAgo * dayMs;
      const joinDate = new Date(joinMs);
      joinDate.setHours(10 + Math.floor(rng() * 7), Math.floor(rng() * 59), 0, 0);
      const createdAtIso = joinDate.toISOString();

      const pendingTx = [];
      let balancePence = 0;
      let lastActivityIso = createdAtIso;

      // ~15% have an opening transfer from the old rewards book
      if (i % 7 === 0) {
        const openingPence = (3 + Math.floor(rng() * 18)) * 100;
        const openIso = new Date(joinDate.getTime() + 15 * 60 * 1000).toISOString();
        pendingTx.push({
          type: 'OPENING_BALANCE',
          purchase: 0,
          pct: null,
          delta: openingPence,
          prev: 0,
          next: openingPence,
          note: 'Transferred from old rewards book',
          iso: openIso,
        });
        balancePence = openingPence;
        lastActivityIso = openIso;
      }

      // 5 to 11 transactions spread between joinDate and today
      const eventCount = 5 + (i % 7);
      const spanMs = Math.max(dayMs, nowMs - joinDate.getTime() - 3600 * 1000);
      const timestamps = [];
      for (let e = 0; e < eventCount; e++) {
        let txMs;
        if (e === eventCount - 1 && i < 20) {
          // Ensure recent & today's activity for live demo analysis
          txMs = nowMs - Math.floor(rng() * 4 * 3600 * 1000);
        } else if (e === eventCount - 1 && i < 180) {
          txMs = nowMs - Math.floor(rng() * 25 * dayMs);
        } else {
          // Spread cleanly across the customer's lifetime so every year of the 10 years has dense history
          const frac = (e + rng() * 0.85) / eventCount;
          txMs = joinDate.getTime() + Math.floor(frac * spanMs);
        }
        const dt = new Date(Math.min(nowMs - 60000, txMs));
        if (nowMs - dt.getTime() > dayMs) {
          dt.setHours(9 + Math.floor(rng() * 8), Math.floor(rng() * 59), Math.floor(rng() * 59), 0);
        }
        timestamps.push(dt.getTime());
      }
      timestamps.sort((a, b) => a - b);

      for (let e = 0; e < timestamps.length; e++) {
        const txIso = new Date(timestamps[e]).toISOString();
        const shouldRedeem = balancePence >= 400 && e > 1 && rng() < 0.25;

        if (shouldRedeem) {
          const redeemFull = rng() < 0.45;
          const redeemPence = redeemFull
            ? balancePence
            : Math.min(balancePence, Math.max(200, Math.floor(balancePence / 200) * 100));
          const prev = balancePence;
          const next = prev - redeemPence;
          pendingTx.push({
            type: 'REDEEM',
            purchase: 0,
            pct: null,
            delta: -redeemPence,
            prev,
            next,
            note: 'Till discount redeemed',
            iso: txIso,
          });
          balancePence = next;
          lastActivityIso = txIso;
        } else {
          const spendPence = Math.round((6.5 + rng() * 72) * 20) * 5;
          const rewardPence = Math.round((spendPence * effectivePercent) / 100);
          const prev = balancePence;
          const next = prev + rewardPence;
          const itemNote = PURCHASE_ITEMS[(i + e * 3 + Math.floor(rng() * 5)) % PURCHASE_ITEMS.length];
          pendingTx.push({
            type: 'PURCHASE',
            purchase: spendPence,
            pct: effectivePercent,
            delta: rewardPence,
            prev,
            next,
            note: itemNote,
            iso: txIso,
          });
          balancePence = next;
          lastActivityIso = txIso;
        }
      }

      const cRes = insertCustomer.run(
        fullName,
        phone,
        address,
        cardNumber,
        notes,
        balancePence,
        customPercent,
        createdAtIso,
        lastActivityIso
      );
      const customerId = Number(cRes.lastInsertRowid);
      createdCustomers++;

      for (const t of pendingTx) {
        insertTx.run(
          customerId,
          t.type,
          t.purchase,
          t.pct,
          t.delta,
          t.prev,
          t.next,
          t.note,
          t.iso
        );
        createdTransactions++;
      }
    }

    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('seeded_once', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    ).run();

    db.exec('COMMIT');
    return {
      seeded: true,
      customers: createdCustomers,
      transactions: createdTransactions,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function ensureInitialSeed(db) {
  return seedTestCustomers(db, { force: false });
}

module.exports = {
  seedTestCustomers,
  ensureInitialSeed,
};
