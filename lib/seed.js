const { getSettings } = require('./db');

const FIRST_NAMES = [
  'Oliver', 'Amelia', 'George', 'Isla', 'Arthur', 'Ava', 'Noah', 'Mia', 'Leo', 'Lily',
  'Harry', 'Sophie', 'Charlie', 'Grace', 'Jack', 'Freya', 'Alfie', 'Poppy', 'Freddie', 'Daisy',
  'Oscar', 'Ella', 'Theo', 'Evie', 'Henry', 'Ruby', 'Archie', 'Emily', 'Teddy', 'Florence',
  'Jacob', 'Willow', 'Thomas', 'Chloe', 'Lucas', 'Sienna', 'Max', 'Hannah', 'Edward', 'Phoebe',
  'James', 'Charlotte', 'William', 'Rosie', 'Isaac', 'Matilda', 'Sebastian', 'Clara', 'Samuel', 'Molly',
];

const LAST_NAMES = [
  'Barker', 'Pawsley', 'Bennett', 'Fletcher', 'Harrison', 'Whitaker', 'Pearson', 'shaw', 'Reynolds', 'Atkinson',
  'Marshall', 'Gallagher', 'Foster', 'Chapman', 'Dawson', 'Hunter', 'Simpson', 'Bates', 'holmes', 'Walsh',
  'Murray', 'Harper', 'Palmer', 'Grant', 'Ellis', 'Bradley', 'Knight', 'Pearce', 'Spencer', 'Howard',
  'Morgan', 'Russell', 'Fox', 'Barnes', 'Hayes', 'Henderson', 'Kerr', 'Webb', 'Porter', 'Mason',
  'Brooks', 'Reid', 'Gibson', 'Armstrong', 'Cunningham', 'Lloyd', 'Dixon', 'Wallace', 'West', 'Cole',
];

const STREETS = [
  'Oak Lane', 'Meadow View', 'High Street', 'Mill Road', 'Station Road',
  'Church Street', 'Park Avenue', 'Willow Close', 'Victoria Road', 'Briar Way',
  'Chestnut Drive', 'Acorn Court', 'Clover Terrace', 'Maple Gardens', 'Woodland Rise',
];

const TOWNS = [
  'Brampton', 'Oakham', 'Market Harborough', 'Stamford', 'Uppingham',
  'Melton Mowbray', 'Kettering', 'Oundle', 'Corby', 'Grantham',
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

// Deterministic PRNG so demo data is rich, repeatable, and realistic
function createRng(seed = 20261128) {
  let state = seed >>> 0;
  return function next() {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function capitalize(word) {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function seedTestCustomers(db, { force = false } = {}) {
  const settings = getSettings(db);
  if (!force && settings.seeded_once === '1') {
    return { seeded: false, reason: 'already_seeded_once' };
  }

  const defaultPercent = Number(settings.default_reward_percent || 5);
  const rng = createRng(424242);
  const now = new Date();
  const sixMonthsMs = 180 * 24 * 60 * 60 * 1000;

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

    const updateBalance = db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, updated_at = ? WHERE id = ?'
    );

    let createdCustomers = 0;
    let createdTransactions = 0;

    for (let i = 0; i < 50; i++) {
      const firstName = FIRST_NAMES[i % FIRST_NAMES.length];
      const lastName = capitalize(LAST_NAMES[(i * 7 + 3) % LAST_NAMES.length]);
      const fullName = `${firstName} ${lastName}`;

      const phoneMid = String(100000 + Math.floor(rng() * 899999));
      const phone = `07${Math.floor(400 + rng() * 550)} ${phoneMid.slice(0, 3)} ${phoneMid.slice(3)}`;

      const houseNo = 1 + Math.floor(rng() * 145);
      const street = STREETS[i % STREETS.length];
      const town = TOWNS[(i * 3) % TOWNS.length];
      const postcode = `LE${10 + (i % 9)} ${1 + (i % 8)}${String.fromCharCode(65 + (i % 20))}${String.fromCharCode(65 + ((i * 5) % 20))}`;
      const address = `${houseNo} ${street}, ${town}, ${postcode}`;

      // Give ~36 customers loyalty cards so card swipe search works immediately in demos
      const cardNumber = i < 36 ? `CK-${1001 + i}` : '';
      const notes = PET_NOTES[i % PET_NOTES.length];

      // Give 6 customers a custom VIP/breeder reward %
      let customPercent = null;
      if (i === 1 || i === 12 || i === 28) customPercent = 7.5;
      else if (i === 5 || i === 19 || i === 41) customPercent = 10;

      const effectivePercent = customPercent !== null ? customPercent : defaultPercent;

      // Created ~182 days ago
      const createdOffset = sixMonthsMs + Math.floor(rng() * 7 * 24 * 60 * 60 * 1000);
      const createdAtDate = new Date(now.getTime() - createdOffset);
      const createdAtIso = createdAtDate.toISOString();

      const cRes = insertCustomer.run(
        fullName,
        phone,
        address,
        cardNumber,
        notes,
        0,
        customPercent,
        createdAtIso,
        createdAtIso
      );
      const customerId = Number(cRes.lastInsertRowid);
      createdCustomers++;

      let balancePence = 0;
      let lastActivityIso = createdAtIso;

      // 12 customers start with an old-system transferred opening balance
      if (i % 4 === 0) {
        const openingPence = (3 + Math.floor(rng() * 18)) * 100; // £3.00 - £20.00
        const openDate = new Date(createdAtDate.getTime() + 60 * 60 * 1000).toISOString();
        insertTx.run(
          customerId,
          'OPENING_BALANCE',
          0,
          null,
          openingPence,
          0,
          openingPence,
          'Transferred from old rewards book',
          openDate
        );
        balancePence += openingPence;
        lastActivityIso = openDate;
        createdTransactions++;
      }

      // Generate 5 to 14 events spread over the past 180 days (including recent days/today)
      const eventCount = 5 + Math.floor(rng() * 10);
      const timestamps = [];
      for (let e = 0; e < eventCount; e++) {
        // Ensure first ~8 customers have activity in the last 3 days (and some today!) for Day analysis
        let msAgo;
        if (e === eventCount - 1 && i < 6) {
          msAgo = Math.floor(rng() * 4 * 60 * 60 * 1000); // Today within last 4 hours
        } else if (e === eventCount - 1 && i < 18) {
          msAgo = Math.floor(rng() * 6 * 24 * 60 * 60 * 1000); // Within last 6 days
        } else {
          msAgo = Math.floor(rng() * (178 * 24 * 60 * 60 * 1000)) + 2 * 60 * 60 * 1000;
        }
        const dt = new Date(now.getTime() - msAgo);
        // Set realistic shop opening hours (09:00 - 17:30) unless it was just a couple hours ago
        if (msAgo > 24 * 60 * 60 * 1000) {
          dt.setHours(9 + Math.floor(rng() * 8), Math.floor(rng() * 59), Math.floor(rng() * 59), 0);
        }
        timestamps.push(dt.getTime());
      }
      timestamps.sort((a, b) => a - b);

      for (let e = 0; e < timestamps.length; e++) {
        const txIso = new Date(timestamps[e]).toISOString();

        // Occasionally redeem if balance >= £4.00
        const shouldRedeem = balancePence >= 400 && e > 1 && rng() < 0.24;
        if (shouldRedeem) {
          // Redeem either full balance or a tidy pound amount
          const redeemFull = rng() < 0.45;
          const redeemPence = redeemFull
            ? balancePence
            : Math.min(balancePence, Math.max(200, Math.floor(balancePence / 200) * 100));

          const prev = balancePence;
          const next = prev - redeemPence;
          insertTx.run(
            customerId,
            'REDEEM',
            0,
            null,
            -redeemPence,
            prev,
            next,
            'Till discount redeemed',
            txIso
          );
          balancePence = next;
          lastActivityIso = txIso;
          createdTransactions++;
        } else {
          // Realistic pet shop spend between £6.50 and £78.00
          const spendPence = Math.round((6.5 + rng() * 71.5) * 20) * 5; // multiples of 5p
          const rewardPence = Math.round((spendPence * effectivePercent) / 100);
          const prev = balancePence;
          const next = prev + rewardPence;
          const itemNote = PURCHASE_ITEMS[Math.floor(rng() * PURCHASE_ITEMS.length)];

          insertTx.run(
            customerId,
            'PURCHASE',
            spendPence,
            effectivePercent,
            rewardPence,
            prev,
            next,
            itemNote,
            txIso
          );
          balancePence = next;
          lastActivityIso = txIso;
          createdTransactions++;
        }
      }

      updateBalance.run(balancePence, lastActivityIso, customerId);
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
