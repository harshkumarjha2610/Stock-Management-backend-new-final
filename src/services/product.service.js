const { Product, ProductSize, sequelize } = require('../models');
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const barcodeService = require('./barcode.service');
const { parsePagination, paginatedResponse } = require('../utils/pagination');

/**
 * Create a product and auto-generate a barcode.
 */
const createProduct = async (data, storeId) => {
  const transaction = await sequelize.transaction();

  try {
    const { sizes, ...productData } = data;

    // Calculate total stock if sizes are provided
    let totalStock = productData.stock_quantity || 0;

    if (sizes && Array.isArray(sizes)) {
      totalStock = sizes.reduce(
        (acc, s) => acc + (parseInt(s.quantity) || 0),
        0
      );
    }

    const product = await Product.create(
      {
        name: productData.name,
        description: productData.description,
        brand: productData.brand,
        sku: productData.sku,
        barcode: productData.barcode,
        item_barcode: productData.item_barcode || null,
        category: productData.category,
        gender: productData.gender,
        fabric: productData.fabric,
        color: productData.color,
        image_url: productData.image_url,

        buying_price:
          productData.purchase_price || productData.buying_price,

        selling_price: productData.selling_price,
        gst_percent: productData.gst_percent,
        is_gst_included: productData.is_gst_included || false,
        purchase_gst_percent: productData.is_gst_included ? (productData.purchase_gst_percent ?? 0) : 0,
        discount_percent: productData.discount_percent !== undefined ? productData.discount_percent : null,
        discounted_price: productData.discounted_price !== undefined ? productData.discounted_price : null,
        min_stock_level: productData.min_stock_level,
        status: productData.status || 'ACTIVE',
        stock_quantity: totalStock,

        unit: productData.unit,
        hsn_code: productData.hsn_code,
        expiry_date: productData.expiry_date,
        mfg_date: productData.mfg_date,

        // NEW FIELDS
        invoice_number: productData.invoice_number,
        purchase_date: productData.purchase_date,

        store_id: storeId,
      },
      { transaction }
    );

    // Create sizes if provided
    if (sizes && Array.isArray(sizes) && sizes.length > 0) {
      const sizesData = [];

      for (const s of sizes) {
        const sizeBarcode = barcodeService.generateSizeBarcodeString(
          storeId,
          product.id,
          s.size
        );

        sizesData.push({
          product_id: product.id,
          size: s.size,
          quantity: s.quantity || 0,
          barcode: sizeBarcode,
          barcode_image_url: null,
        });
      }

      await ProductSize.bulkCreate(sizesData, { transaction });
    } else {
      // Generate barcode after creation for products without sizes
      const barcodeString = barcodeService.generateBarcodeString(
        storeId,
        product.id
      );

      await product.update(
        {
          barcode: barcodeString,
          barcode_image_url: null,
        },
        { transaction }
      );
    }

    await transaction.commit();

    return await Product.findByPk(product.id, {
      include: [{ association: 'sizes' }],
    });
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};

/**
 * Get paginated product list with optional search and filtering.
 */
const getProducts = async (storeId, query = {}) => {
  const { page, limit, offset } = parsePagination(query);

  const where = {
    store_id: storeId,
  };

  // Search by name, invoice_number, brand, sku, barcode, or hsn_code
  if (query.search) {
    where[Op.or] = [
      { name: { [Op.iLike]: `%${query.search}%` } },
      { invoice_number: { [Op.iLike]: `%${query.search}%` } },
      { brand: { [Op.iLike]: `%${query.search}%` } },
      { sku: { [Op.iLike]: `%${query.search}%` } },
      { barcode: { [Op.iLike]: `%${query.search}%` } },
      { item_barcode: { [Op.iLike]: `%${query.search}%` } },
      { hsn_code: { [Op.iLike]: `%${query.search}%` } },
    ];
  }

  // Filter by invoice number
  if (query.invoice_number) {
    where.invoice_number = {
      [Op.iLike]: `%${query.invoice_number}%`,
    };
  }

  // Filter by category
  if (query.category) {
    where.category = query.category;
  }

  // Filter by brand
  if (query.brand) {
    where.brand = query.brand;
  }

  const findOptions = {
    where,
    include: [{ association: 'sizes' }],
    order: [['created_at', 'DESC']],
  };

  if (query.page || query.limit) {
    findOptions.limit = limit;
    findOptions.offset = offset;
  }

  const { rows, count } = await Product.findAndCountAll(findOptions);

  if (!query.page) return rows;

  return paginatedResponse(rows, count, page, limit);
};

/**
 * Get a single product by ID within a store.
 */
const getProductById = async (id, storeId) => {
  const product = await Product.findOne({
    where: {
      id,
      store_id: storeId,
    },
    include: [{ association: 'sizes' }],
  });

  if (!product) {
    throw new AppError('Product not found.', 404);
  }

  return product;
};

/**
 * Update a product within a store.
 */
const updateProduct = async (id, data, storeId) => {
  const transaction = await sequelize.transaction();

  try {
    const product = await getProductById(id, storeId);

    const { sizes, ...productData } = data;

    // Update stock from sizes
    if (sizes && Array.isArray(sizes)) {
      productData.stock_quantity = sizes.reduce(
        (acc, s) => acc + (parseInt(s.quantity) || 0),
        0
      );

      const existingSizes = await ProductSize.findAll({
        where: {
          product_id: id,
        },
        transaction,
      });

      const existingSizesMap = {};

      existingSizes.forEach((s) => {
        existingSizesMap[s.size] = s;
      });

      const incomingSizeNames = sizes.map((s) => s.size);

      const sizesToDelete = existingSizes.filter(
        (s) => !incomingSizeNames.includes(s.size)
      );

      if (sizesToDelete.length > 0) {
        await ProductSize.destroy({
          where: {
            id: {
              [Op.in]: sizesToDelete.map((s) => s.id),
            },
          },
          transaction,
        });
      }

      for (const s of sizes) {
        const existing = existingSizesMap[s.size];

        if (existing) {
          await existing.update(
            {
              quantity: s.quantity || 0,
            },
            { transaction }
          );
        } else {
          const sizeBarcode =
            barcodeService.generateSizeBarcodeString(
              storeId,
              id,
              s.size
            );

          await ProductSize.create(
            {
              product_id: id,
              size: s.size,
              quantity: s.quantity || 0,
              barcode: sizeBarcode,
              barcode_image_url: null,
            },
            { transaction }
          );
        }
      }
    }

    const updateData = {
      name: productData.name,
      description: productData.description,
      brand: productData.brand,
      sku: productData.sku,
      category: productData.category,
      gender: productData.gender,
      fabric: productData.fabric,
      color: productData.color,
      image_url: productData.image_url,

      buying_price:
        productData.purchase_price || productData.buying_price,

      selling_price: productData.selling_price,
      gst_percent: productData.gst_percent,
      is_gst_included: productData.is_gst_included !== undefined ? productData.is_gst_included : false,
      purchase_gst_percent: productData.is_gst_included ? (productData.purchase_gst_percent ?? 0) : 0,
      discount_percent: productData.discount_percent !== undefined ? productData.discount_percent : null,
      discounted_price: productData.discounted_price !== undefined ? productData.discounted_price : null,
      min_stock_level: productData.min_stock_level,
      status: productData.status,

      unit: productData.unit,
      hsn_code: productData.hsn_code,
      expiry_date: productData.expiry_date,
      mfg_date: productData.mfg_date,

      // NEW FIELDS
      invoice_number: productData.invoice_number,
      purchase_date: productData.purchase_date,
    };

    if (productData.stock_quantity !== undefined) {
      updateData.stock_quantity = productData.stock_quantity;
    }

    if (productData.barcode !== undefined) {
      updateData.barcode = productData.barcode;
      updateData.barcode_image_url = null;
    }

    if (productData.item_barcode !== undefined) {
      updateData.item_barcode = productData.item_barcode || null;
    }

    await product.update(updateData, { transaction });

    await transaction.commit();

    return await getProductById(id, storeId);
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};
/**
 * Get unique dropdown values from existing products.
 */
const getDropdownValues = async (storeId) => {
  const products = await Product.findAll({
    where: {
      store_id: storeId,
    },
    attributes: [
      "name",
      "category",
      "brand",
      "fabric",
      "color",
      "gender",
      "invoice_number",
      "purchase_date",
    ],
    raw: true,
  });

  const unique = (key) => [
    ...new Set(
      products
        .map((p) =>
          typeof p[key] === "string"
            ? p[key].trim()
            : p[key]
        )
        .filter(
          (v) =>
            v !== null &&
            v !== undefined &&
            String(v).trim() !== ""
        )
    ),
  ].sort();

  return {
    names: unique("name"),
    categories: unique("category"),
    brands: unique("brand"),
    fabrics: unique("fabric"),
    colors: unique("color"),
    genders: unique("gender"),
    invoiceNumbers: unique("invoice_number"),
    purchaseDates: [
      ...new Set(
        products
          .map((p) =>
            p.purchase_date
              ? new Date(p.purchase_date)
                .toISOString()
                .split("T")[0]
              : null
          )
          .filter(Boolean)
      ),
    ].sort(),
  };


};

/**
 * Delete a product within a store.
 */
const deleteProduct = async (id, storeId) => {
  const product = await getProductById(id, storeId);

  await product.destroy();

  return {
    message: 'Product deleted successfully.',
  };
};

module.exports = {
  createProduct,
  getProducts,
  getProductById,
  getDropdownValues,
  updateProduct,
  deleteProduct,
};