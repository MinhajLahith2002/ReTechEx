import Product from '../models/Product.js';
import Discount from '../models/Discount.js';
import AppConfig from '../models/AppConfig.js'; 
import { asyncHandler } from '../middleware/errorHandler.js';

// Helper function to get active bulk discount
const getActiveBulkDiscount = async () => {
  try {
    const config = await AppConfig.findOne();
    if (!config || !config.bulkDiscount) return null;
    
    const bulkDiscount = config.bulkDiscount;
    const now = new Date();
    const startDate = new Date(bulkDiscount.startDate);
    const endDate = new Date(bulkDiscount.endDate);
    
    // Check if bulk discount is active and valid
    if (bulkDiscount.active && now >= startDate && now <= endDate && bulkDiscount.percent > 0) {
      return {
        ...bulkDiscount,
        type: 'percentage',
        value: bulkDiscount.percent,
        scope: 'bulk',
        name: bulkDiscount.name || 'Site-wide Discount',
        description: bulkDiscount.description || ''
      };
    }
    return null;
  } catch (error) {
    console.error('Error getting bulk discount:', error);
    return null;
  }
};

// @desc    Get all products with filters
// @route   GET /api/products
// @access  Public
export const getProducts = asyncHandler(async (req, res) => {
  const {
    search,
    category,
    condition,
    minPrice,
    maxPrice,
    sort = 'createdAt',
    order = 'desc',
    page = 1,
    limit = 12,
    status = 'listed'
  } = req.query;

  // Build query
  let query = {};

  // Text search
  if (search) {
    query.$text = { $search: search };
  }

  // Filters
  if (category) query.category = category;
  if (condition) query.condition = condition;
  if (status) query.status = status;

  // Price range
  if (minPrice || maxPrice) {
    query.price = {};
    if (minPrice) query.price.$gte = Number(minPrice);
    if (maxPrice) query.price.$lte = Number(maxPrice);
  }

  // Pagination
  const skip = (Number(page) - 1) * Number(limit);

  // Sort
  const sortOrder = order === 'asc' ? 1 : -1;
  let sortQuery = {};
  
  if (sort === 'price') {
    sortQuery.price = sortOrder;
  } else if (sort === 'name') {
    sortQuery.name = sortOrder;
  } else {
    sortQuery.createdAt = sortOrder;
  }

  // Execute query
  const products = await Product.find(query)
    .sort(sortQuery)
    .limit(Number(limit))
    .skip(skip);

  // Get total count for pagination
  const total = await Product.countDocuments(query);

  // ✅ IMPROVED: Get bulk discount once for all products
  const bulkDiscount = await getActiveBulkDiscount();
  console.log('🔍 BULK DISCOUNT STATUS:', bulkDiscount ? `Active: ${bulkDiscount.value}%` : 'Inactive');

  // Calculate final prices with discounts
  const productsWithPrices = await Promise.all(
    products.map(async (product) => {
      const productObj = product.toObject();
      
      const now = new Date();
      
      // 1. Product-specific discounts
      const productDiscounts = await Discount.find({
        scope: 'product',
        productId: product._id,
        isActive: true,
        startDate: { $lte: now },
        endDate: { $gte: now }
      });

      // 2. Category-specific discounts
      const categoryDiscounts = await Discount.find({
        scope: 'category',
        category: product.category,
        isActive: true,
        startDate: { $lte: now },
        endDate: { $gte: now }
      });

      // Combine individual discounts
      const allIndividualDiscounts = [...productDiscounts, ...categoryDiscounts];
      const bestIndividualDiscount = allIndividualDiscounts.length > 0 ? allIndividualDiscounts[0] : null;

      // 3. Apply the best discount (individual OR bulk)
      let bestDiscount = bestIndividualDiscount;
      
      // If bulk discount exists and no individual discount, or if bulk is better
      if (bulkDiscount && (!bestIndividualDiscount || bulkDiscount.value > bestIndividualDiscount.value)) {
        bestDiscount = bulkDiscount;
      }

      console.log('🔍 PRODUCT DISCOUNTS:', {
        product: product.name,
        individualDiscounts: allIndividualDiscounts.length,
        bulkDiscount: bulkDiscount ? `${bulkDiscount.value}%` : 'None',
        appliedDiscount: bestDiscount ? `${bestDiscount.value}% (${bestDiscount.scope})` : 'None'
      });

      if (bestDiscount) {
        productObj.finalPrice = bestDiscount.calculateDiscountedPrice ? 
          bestDiscount.calculateDiscountedPrice(product.price) : 
          product.price * (1 - bestDiscount.value / 100);
        productObj.hasDiscount = true;
        productObj.discount = bestDiscount;
        productObj.originalPrice = product.price;
      } else {
        productObj.finalPrice = product.price;
        productObj.hasDiscount = false;
        productObj.originalPrice = product.price;
      }

      return productObj;
    })
  );

  res.json({
    success: true,
    count: products.length,
    total,
    totalPages: Math.ceil(total / Number(limit)),
    currentPage: Number(page),
    products: productsWithPrices
  });
});

// @desc    Get single product
// @route   GET /api/products/:id
// @access  Public
export const getProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);

  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  const now = new Date();
  
  console.log('🔍 BACKEND - Getting product:', product.name, 'Category:', product.category);
  
  // ✅ ADDED: Get bulk discount
  const bulkDiscount = await getActiveBulkDiscount();
  
  // 1. Product-specific discounts
  const productDiscounts = await Discount.find({
    scope: 'product',
    productId: product._id,
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gte: now }
  });

  // 2. Category-specific discounts
  const categoryDiscounts = await Discount.find({
    scope: 'category',
    category: product.category,
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gte: now }
  });

  const allIndividualDiscounts = [...productDiscounts, ...categoryDiscounts];
  const bestIndividualDiscount = allIndividualDiscounts.length > 0 ? allIndividualDiscounts[0] : null;

  // 3. Apply the best discount (individual OR bulk)
  let bestDiscount = bestIndividualDiscount;
  
  // If bulk discount exists and no individual discount, or if bulk is better
  if (bulkDiscount && (!bestIndividualDiscount || bulkDiscount.value > bestIndividualDiscount.value)) {
    bestDiscount = bulkDiscount;
  }

  console.log('🔍 BACKEND - Discount Analysis:', {
    product: product.name,
    productDiscounts: productDiscounts.length,
    categoryDiscounts: categoryDiscounts.length,
    bulkDiscount: bulkDiscount ? `${bulkDiscount.value}%` : 'None',
    bestDiscount: bestDiscount ? {
      name: bestDiscount.name,
      type: bestDiscount.type,
      value: bestDiscount.value,
      scope: bestDiscount.scope
    } : null
  });

  const productObj = product.toObject();
  
  if (bestDiscount) {
    // Use the discount's calculate method if available, otherwise calculate manually
    productObj.finalPrice = bestDiscount.calculateDiscountedPrice ? 
      bestDiscount.calculateDiscountedPrice(product.price) : 
      product.price * (1 - bestDiscount.value / 100);
    productObj.hasDiscount = true;
    productObj.discount = bestDiscount;
    productObj.originalPrice = product.price;
    
    console.log('🔍 BACKEND - Applied Discount:', {
      originalPrice: product.price,
      finalPrice: productObj.finalPrice,
      discountName: bestDiscount.name,
      discountType: bestDiscount.type,
      discountValue: bestDiscount.value,
      savings: (product.price - productObj.finalPrice).toFixed(2)
    });
  } else {
    productObj.finalPrice = product.price;
    productObj.hasDiscount = false;
    productObj.originalPrice = product.price;
    console.log('🔍 BACKEND - No discount applied to', product.name);
  }

  res.json({
    success: true,
    product: productObj
  });
});


// @desc    Create product
// @route   POST /api/products
// @access  Private/Admin
export const createProduct = asyncHandler(async (req, res) => {
  const {
    name,
    category,
    condition,
    price,
    description = '',
    brand = '',
    stockQuantity = 0,
    lowStockThreshold = 10,
    tags,
    status,
  } = req.body;

  // Store image in images array
  const images = req.file ? [`/uploads/${req.file.filename}`] : [];

  // Cast numerics
  const prod = await Product.create({
    name,
    category,
    condition,
    price: Number(price),
    description,
    brand,
    stockQuantity: Number(stockQuantity),
    lowStockThreshold: Number(lowStockThreshold),
    images, // ✅ Use images array
    tags,
    status: status || 'listed',
  });

  res.status(201).json({ success: true, message: 'Product created successfully', product: prod });
});

// @desc    Update product
// @route   PUT /api/products/:id
// @access  Private/Admin
export const updateProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);
  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  // Allowed fields
  const payload = {};
  [
    'name',
    'category',
    'condition',
    'description',
    'brand',
    'tags',
    'status',
  ].forEach((k) => {
    if (k in req.body) payload[k] = req.body[k];
  });

  if ('price' in req.body) payload.price = Number(req.body.price);
  if ('stockQuantity' in req.body) payload.stockQuantity = Number(req.body.stockQuantity);
  if ('lowStockThreshold' in req.body) payload.lowStockThreshold = Number(req.body.lowStockThreshold);

  //  Add new image to images array
  if (req.file) {
  const newImagePath = `/uploads/${req.file.filename}`;
  // NOTE: This REPLACES any existing images with the new one.
  // If you need to keep previous images, you'd need a more complex array management on the frontend.
  payload.images = [newImagePath]; 
}

  const updated = await Product.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true });
  res.json({ success: true, message: 'Product updated successfully', product: updated });
});

// @desc    Delete product
// @route   DELETE /api/products/:id
// @access  Private/Admin
export const deleteProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);

  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  await product.deleteOne();

  res.json({
    success: true,
    message: 'Product deleted successfully'
  });
});

// @desc    Update product stock
// @route   PATCH /api/products/:id/stock
// @access  Private/Admin/Staff
export const updateStock = asyncHandler(async (req, res) => {
  const { quantity, action, note } = req.body;

  if (!quantity || !action) {
    res.status(400);
    throw new Error('Please provide quantity and action (increment/decrement)');
  }

  const product = await Product.findById(req.params.id);

  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  // Update stock
  if (action === 'increment') {
    product.stockQuantity += Number(quantity);
    product.lastRestocked = new Date();
  } else if (action === 'decrement') {
    if (product.stockQuantity < quantity) {
      res.status(400);
      throw new Error('Insufficient stock');
    }
    product.stockQuantity -= Number(quantity);
  } else {
    res.status(400);
    throw new Error('Invalid action. Use "increment" or "decrement"');
  }

  // Update status based on stock
  if (product.stockQuantity === 0) {
    product.status = 'out_of_stock';
  } else if (product.status === 'out_of_stock') {
    product.status = 'listed';
  }

  await product.save();

  res.json({
    success: true,
    message: 'Stock updated successfully',
    product: {
      id: product._id,
      name: product.name,
      stockQuantity: product.stockQuantity,
      status: product.status,
      isLowStock: product.isLowStock,
      isOutOfStock: product.isOutOfStock
    },
    note
  });
});

// @desc    Get low stock products
// @route   GET /api/products/low-stock
// @access  Private/Admin/Staff
export const getLowStockProducts = asyncHandler(async (req, res) => {
  const { threshold = 10 } = req.query;

  const products = await Product.find({
    stockQuantity: { $lte: Number(threshold), $gt: 0 },
    status: 'listed'
  }).sort({ stockQuantity: 1 });

  res.json({
    success: true,
    count: products.length,
    threshold: Number(threshold),
    products
  });
});

// @desc    Get out of stock products
// @route   GET /api/products/out-of-stock
// @access  Private/Admin/Staff
export const getOutOfStockProducts = asyncHandler(async (req, res) => {
  const products = await Product.find({
    stockQuantity: 0
  }).sort({ updatedAt: -1 });

  res.json({
    success: true,
    count: products.length,
    products
  });
});