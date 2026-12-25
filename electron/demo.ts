import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import type { ConnectionConfig } from '../shared/types';

export const DEMO_CONNECTION_ID = 'demo-commerce';

const SCHEMA = `
CREATE TABLE stores (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  country TEXT NOT NULL,
  opened_at TEXT NOT NULL
);
CREATE TABLE employees (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  manager_id INTEGER REFERENCES employees(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  hired_at TEXT NOT NULL
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  city TEXT,
  country TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES categories(id)
);
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  contact_email TEXT,
  country TEXT NOT NULL
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  unit_price REAL NOT NULL,
  stock INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  status TEXT NOT NULL,
  order_date TEXT NOT NULL,
  total_amount REAL NOT NULL,
  shipping_address TEXT
);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0
);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL,
  amount REAL NOT NULL,
  paid_at TEXT,
  status TEXT NOT NULL
);
CREATE TABLE shipments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  carrier TEXT NOT NULL,
  tracking_no TEXT NOT NULL,
  shipped_at TEXT,
  delivered_at TEXT
);
CREATE TABLE inventory (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  quantity INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  rating INTEGER NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_date ON orders(order_date);
CREATE INDEX idx_items_order ON order_items(order_id);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE VIEW v_order_summary AS
  SELECT o.id AS order_id, c.name AS customer, o.status, o.total_amount, o.order_date
  FROM orders o JOIN customers c ON c.id = o.customer_id;
`;

const SURNAMES = ['张', '王', '李', '赵', '刘', '陈', '杨', '黄', '周', '吴', '徐', '孙', '马', '朱', '胡', '郭'];
const GIVEN = ['伟', '芳', '娜', '敏', '静', '磊', '洋', '勇', '艳', '杰', '涛', '明', '超', '秀英', '丽', '强', '军', '霞'];
const CITIES = ['上海', '北京', '深圳', '杭州', '成都', '广州', '武汉', '南京', '西安', '苏州'];
const CATEGORY_NAMES = ['数码电子', '家居生活', '服饰鞋包', '美妆个护', '食品饮料', '运动户外', '图书文创', '母婴玩具', '家用电器', '办公用品'];
const SUB_CATEGORIES: [string, number][] = [
  ['手机通讯', 1],
  ['电脑配件', 1],
  ['厨房用品', 2],
  ['运动鞋服', 6]
];
const SUPPLIERS = [
  '华鑫供应链有限公司', '远航国际贸易', '晨光制造集团', '南山电子科技',
  '优选日用品公司', '恒达服饰实业', '星海食品有限公司', '锐动体育用品'
];
const PRODUCT_WORDS: [string, number, number][] = [
  ['轻奢无线耳机', 1, 699], ['机械键盘', 1, 459], ['4K 显示器', 1, 1899], ['便携充电宝', 1, 129],
  ['智能手表', 1, 1299], ['蓝牙音箱', 1, 399], ['人体工学椅', 2, 1599], ['香薰加湿器', 2, 189],
  ['记忆棉枕头', 2, 239], ['陶瓷餐具套装', 2, 329], ['纯棉衬衫', 3, 199], ['轻薄羽绒服', 3, 599],
  ['运动跑鞋', 6, 459], ['双肩通勤包', 3, 289], ['保湿面霜', 4, 268], ['氨基酸洗发水', 4, 89],
  ['精华液', 4, 399], ['手工坚果礼盒', 5, 158], ['云南咖啡豆', 5, 98], ['低脂牛奶', 5, 69],
  ['瑜伽垫', 6, 129], ['户外帐篷', 6, 899], ['登山背包', 6, 469], ['《数据库系统概念》', 7, 128],
  ['《数据之美》', 7, 89], ['儿童积木', 8, 199], ['婴儿推车', 8, 1299], ['遥控汽车', 8, 159],
  ['空气净化器', 9, 1799], ['扫地机器人', 9, 2499], ['电饭煲', 9, 399], ['破壁机', 9, 699],
  ['商务笔记本', 10, 39], ['中性笔套装', 10, 25], ['桌面收纳盒', 10, 59], ['白板', 10, 189],
  ['护眼台灯', 9, 259], ['保温杯', 2, 119], ['行车记录仪', 1, 499], ['智能门锁', 2, 1599]
];
const ORDER_STATUS = ['completed', 'completed', 'shipped', 'paid', 'pending', 'cancelled'];
const PAY_METHODS = ['微信支付', '支付宝', '银行卡', '云闪付'];
const CARRIERS = ['顺丰速运', '京东物流', '中通快递', '圆通速递'];
const REVIEW_COMMENTS = [
  '物流很快，包装完好，使用体验不错。',
  '性价比很高，会推荐给朋友。',
  '整体满意，颜色和图片一致。',
  '质量一般，但价位可以接受。',
  '客服响应及时，售后处理很专业。',
  '第二次回购了，品质稳定。',
  '功能符合预期，细节还能再打磨。',
  '收到货有一点小瑕疵，客服已补发。'
];

function createRandom(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

function dateAt(dayOffset: number, hour = 9, minute = 0): string {
  const base = Date.UTC(2024, 0, 1, 0, 0, 0);
  const d = new Date(base + dayOffset * 86400000 + hour * 3600000 + minute * 60000);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function randomName(rand: () => number): string {
  return SURNAMES[Math.floor(rand() * SURNAMES.length)] + GIVEN[Math.floor(rand() * GIVEN.length)];
}

function insert(db: Database, table: string, columns: string[], rows: unknown[][]) {
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  const stmt = db.prepare(sql);
  try {
    for (const row of rows) stmt.run(row as never[]);
  } finally {
    stmt.free();
  }
}

export async function ensureDemoDatabase(userDataDir: string): Promise<string> {
  const dir = path.join(userDataDir, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'commerce-demo.db');
  if (fs.existsSync(file) && fs.statSync(file).size > 4096) return file;

  const distDir = path.dirname(require.resolve('sql.js'));
  const SQL = await initSqlJs({ locateFile: (name: string) => path.join(distDir, name) });
  const db = new SQL.Database();
  db.exec(SCHEMA);

  const rand = createRandom(20241202);
  const stores = [
    [1, '上海旗舰店', '上海', '中国', '2019-03-18'],
    [2, '北京朝阳店', '北京', '中国', '2020-06-01'],
    [3, '深圳南山店', '深圳', '中国', '2020-11-11'],
    [4, '杭州西湖店', '杭州', '中国', '2021-05-20'],
    [5, '成都高新店', '成都', '中国', '2022-08-08'],
    [6, '广州天河店', '广州', '中国', '2023-01-09']
  ];
  insert(db, 'stores', ['id', 'name', 'city', 'country', 'opened_at'], stores);

  const roles = ['店长', '副店长', '销售顾问', '销售顾问', '库管', '收银员'];
  const employees: unknown[][] = [];
  for (let i = 1; i <= 18; i++) {
    employees.push([
      i,
      randomName(rand),
      roles[(i - 1) % roles.length],
      i <= 6 ? null : ((i - 1) % 6) + 1,
      ((i - 1) % 6) + 1,
      dateAt(-400 + i * 23, 9, 30)
    ]);
  }
  insert(db, 'employees', ['id', 'name', 'role', 'manager_id', 'store_id', 'hired_at'], employees);

  const customers: unknown[][] = [];
  for (let i = 1; i <= 60; i++) {
    const city = CITIES[Math.floor(rand() * CITIES.length)];
    customers.push([
      i,
      randomName(rand),
      `customer${String(i).padStart(3, '0')}@example.com`,
      `13${String(800000000 + Math.floor(rand() * 99999999)).slice(0, 9)}`,
      city,
      '中国',
      dateAt(-600 + i * 9, 10, 15)
    ]);
  }
  insert(db, 'customers', ['id', 'name', 'email', 'phone', 'city', 'country', 'created_at'], customers);

  const categories: unknown[][] = CATEGORY_NAMES.map((name, index) => [index + 1, name, null]);
  SUB_CATEGORIES.forEach(([name, parent], index) => {
    categories.push([CATEGORY_NAMES.length + index + 1, name, parent]);
  });
  insert(db, 'categories', ['id', 'name', 'parent_id'], categories);

  const suppliers: unknown[][] = SUPPLIERS.map((name, index) => [
    index + 1,
    name,
    `contact${index + 1}@supplier.example.com`,
    '中国'
  ]);
  insert(db, 'suppliers', ['id', 'name', 'contact_email', 'country'], suppliers);

  const products: unknown[][] = [];
  PRODUCT_WORDS.forEach(([name, categoryId, price], index) => {
    products.push([
      index + 1,
      name,
      categoryId,
      (index % 8) + 1,
      price,
      Math.floor(rand() * 400) + 20,
      index % 11 === 0 ? 'offline' : 'active',
      dateAt(-300 + index * 5, 11, 0)
    ]);
  });
  insert(db, 'products', ['id', 'name', 'category_id', 'supplier_id', 'unit_price', 'stock', 'status', 'created_at'], products);

  const orderRows: unknown[][] = [];
  const itemRows: unknown[][] = [];
  const totals: number[] = [];
  let itemId = 1;
  for (let i = 1; i <= 120; i++) {
    const status = ORDER_STATUS[Math.floor(rand() * ORDER_STATUS.length)];
    const dayOffset = Math.floor(rand() * 300) - 150;
    const itemCount = 1 + Math.floor(rand() * 4);
    let total = 0;
    for (let j = 0; j < itemCount; j++) {
      const productId = 1 + Math.floor(rand() * PRODUCT_WORDS.length);
      const unitPrice = PRODUCT_WORDS[productId - 1][2] as number;
      const quantity = 1 + Math.floor(rand() * 3);
      const discount = rand() > 0.75 ? 0.1 : 0;
      total += unitPrice * quantity * (1 - discount);
      itemRows.push([itemId++, i, productId, quantity, unitPrice, discount]);
    }
    total = Math.round(total * 100) / 100;
    totals.push(total);
    const city = CITIES[Math.floor(rand() * CITIES.length)];
    orderRows.push([
      i,
      1 + Math.floor(rand() * 60),
      1 + Math.floor(rand() * 18),
      1 + Math.floor(rand() * 6),
      status,
      dateAt(dayOffset, 9 + Math.floor(rand() * 10), Math.floor(rand() * 60)),
      total,
      `${city}市示例路 ${100 + i} 号`
    ]);
  }
  insert(db, 'orders', ['id', 'customer_id', 'employee_id', 'store_id', 'status', 'order_date', 'total_amount', 'shipping_address'], orderRows);
  insert(db, 'order_items', ['id', 'order_id', 'product_id', 'quantity', 'unit_price', 'discount'], itemRows);

  const payments: unknown[][] = [];
  let paymentId = 1;
  orderRows.forEach((order, index) => {
    const status = String(order[4]);
    if (status === 'pending' || status === 'cancelled') return;
    payments.push([
      paymentId++,
      index + 1,
      PAY_METHODS[Math.floor(rand() * PAY_METHODS.length)],
      totals[index],
      dateAt(Math.floor(rand() * 300) - 150, 12, 30),
      status === 'completed' && rand() > 0.92 ? 'refunded' : 'success'
    ]);
  });
  insert(db, 'payments', ['id', 'order_id', 'method', 'amount', 'paid_at', 'status'], payments);

  const shipments: unknown[][] = [];
  let shipmentId = 1;
  orderRows.forEach((order, index) => {
    const status = String(order[4]);
    if (status !== 'shipped' && status !== 'completed') return;
    const shippedDay = -140 + index;
    shipments.push([
      shipmentId++,
      index + 1,
      CARRIERS[Math.floor(rand() * CARRIERS.length)],
      `SF${String(100000000 + Math.floor(rand() * 899999999))}`,
      dateAt(shippedDay, 15, 0),
      status === 'completed' ? dateAt(shippedDay + 2, 11, 20) : null
    ]);
  });
  insert(db, 'shipments', ['id', 'order_id', 'carrier', 'tracking_no', 'shipped_at', 'delivered_at'], shipments);

  const inventory: unknown[][] = [];
  let inventoryId = 1;
  for (let storeId = 1; storeId <= 6; storeId++) {
    for (let productId = 1; productId <= 40; productId++) {
      if (rand() > 0.55) continue;
      inventory.push([inventoryId++, productId, storeId, Math.floor(rand() * 180), dateAt(-30 + Math.floor(rand() * 30), 18, 0)]);
    }
  }
  insert(db, 'inventory', ['id', 'product_id', 'store_id', 'quantity', 'updated_at'], inventory);

  const reviews: unknown[][] = [];
  for (let i = 1; i <= 90; i++) {
    reviews.push([
      i,
      1 + Math.floor(rand() * 40),
      1 + Math.floor(rand() * 60),
      3 + Math.floor(rand() * 3),
      REVIEW_COMMENTS[Math.floor(rand() * REVIEW_COMMENTS.length)],
      dateAt(-140 + Math.floor(rand() * 280), 20, 10)
    ]);
  }
  insert(db, 'reviews', ['id', 'product_id', 'customer_id', 'rating', 'comment', 'created_at'], reviews);

  const bytes = db.export();
  db.close();
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

export function buildDemoConnection(filePath: string): ConnectionConfig {
  return {
    id: DEMO_CONNECTION_ID,
    name: '示例 · 电商业务库',
    type: 'sqlite',
    filePath,
    color: '#8FBF6A',
    demo: true
  };
}
