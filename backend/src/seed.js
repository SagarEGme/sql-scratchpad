export function seedDatabase(db) {
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      stock INTEGER NOT NULL CHECK (stock >= 0)
    );

    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      status TEXT NOT NULL DEFAULT 'paid',
      ordered_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT INTO users (name, email, role) VALUES
      ('Aarav Sharma', 'aarav@example.com', 'admin'),
      ('Sita Thapa', 'sita@example.com', 'member'),
      ('Rohan Gurung', 'rohan@example.com', 'member'),
      ('Maya Adhikari', 'maya@example.com', 'analyst');

    INSERT INTO products (sku, title, price_cents, stock) VALUES
      ('SKU-KB-01', 'Mechanical Keyboard', 12900, 25),
      ('SKU-MS-02', 'Wireless Ergonomic Mouse', 7900, 40),
      ('SKU-MN-03', '27-inch IPS Monitor', 34900, 12),
      ('SKU-HB-04', 'USB-C Thunderbolt Hub', 9900, 30);

    INSERT INTO orders (user_id, product_id, quantity, status) VALUES
      (1, 1, 1, 'paid'),
      (1, 3, 1, 'paid'),
      (2, 2, 2, 'paid'),
      (3, 4, 1, 'pending'),
      (4, 1, 1, 'shipped');
  `);
}

export function resetDatabase(db) {
  db.exec(`
    DROP TABLE IF EXISTS orders;
    DROP TABLE IF EXISTS products;
    DROP TABLE IF EXISTS users;
  `);
  seedDatabase(db);
}
