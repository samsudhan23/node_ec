const Orders = require('../model/placeOrderModel');
const Products = require('../model/ProductModel');
const Users = require('../model/User');
const Wishlist = require('../model/wishlistModel');
const Cart = require('../model/cartModel');
const Membership = require('../model/Membership');
const MembershipPayment = require('../model/MembershipPayment');
const MembershipPlan = require('../model/MembershipPlan');
const membershipService = require('./membershipService');
const { growthPercent, fillSeries } = require('../utils/dashboardRange');

const TZ = 'Asia/Kolkata';
const ORDER_STATUSES = ['Placed', 'Processing', 'Shipped', 'Delivered', 'Cancelled'];
const PAYMENT_STATUSES = ['Pending', 'Paid', 'Failed'];
const PAYMENT_METHODS = ['COD', 'Online'];

const UNAVAILABLE = [
    {
        key: 'profit',
        reason: 'Products do not store a cost price, so profit cannot be calculated from real records.'
    },
    {
        key: 'coupons',
        reason: 'There is no coupon collection or discount field on orders.'
    },
    {
        key: 'returns',
        reason: 'There is no return or refund collection. Cancelled orders are reported separately and are not treated as returns.'
    },
    {
        key: 'shippingCharges',
        reason: 'Orders do not persist delivery charges. Checkout may send deliveryCharge, but the order schema does not store it.'
    },
    {
        key: 'discountAmount',
        reason: 'Orders do not store a discount amount.'
    },
    {
        key: 'refundAmount',
        reason: 'Orders do not store refund amounts or refund status.'
    },
    {
        key: 'productViews',
        reason: 'Product view tracking is not stored. View counts are omitted.'
    },
    {
        key: 'colorStock',
        reason: 'Stock is tracked by size on each product. Colors are product attributes and do not have their own quantities.'
    },
    {
        key: 'stockMovement',
        reason: 'There is no inventory ledger, so stock movement history is not available.'
    },
    {
        key: 'abandonedCarts',
        reason: 'Carts are active baskets. There is no checkout-started or abandoned timestamp, so abandoned-cart conversion is not calculated.'
    },
    {
        key: 'delayedDeliveries',
        reason: 'Orders do not store a promised delivery date, so delayed deliveries cannot be identified.'
    },
    {
        key: 'reviews',
        reason: 'There is no review collection. Only the rating summary stored on each product is shown when it has a count.'
    },
    {
        key: 'adminAudit',
        reason: 'There is no admin activity log. Recent product and order updates use document timestamps only.'
    }
];

function orderDateExpression() {
    return { $ifNull: ['$placedAt', '$createdAt'] };
}

function inWindow(start, end) {
    return {
        $expr: {
            $and: [
                { $gte: [orderDateExpression(), start] },
                { $lte: [orderDateExpression(), end] }
            ]
        }
    };
}

function paidMatch(start, end) {
    return {
        orderStatus: { $ne: 'Cancelled' },
        paymentStatus: 'Paid',
        ...inWindow(start, end)
    };
}

function roundMoney(value) {
    return Number((Number(value) || 0).toFixed(2));
}

function sellingPriceExpression(prefix) {
    const discount = prefix ? `$${prefix}.discountPrice` : '$discountPrice';
    const price = prefix ? `$${prefix}.price` : '$price';
    return {
        $cond: [{ $gt: [discount, 0] }, discount, { $ifNull: [price, 0] }]
    };
}

async function countOrders(match) {
    return Orders.countDocuments(match);
}

async function sumRevenue(match) {
    const [row] = await Orders.aggregate([
        { $match: match },
        { $group: { _id: null, total: { $sum: { $ifNull: ['$totalAmount', 0] } }, count: { $sum: 1 } } }
    ]);
    return {
        total: roundMoney(row?.total),
        count: row?.count || 0
    };
}

async function getSummary(query) {
    const { start, end, prevStart, prevEnd, lowStock } = query;
    const [
        revenue,
        previousRevenue,
        orders,
        previousOrders,
        customers,
        newCustomers,
        previousNewCustomers,
        products,
        newProducts,
        previousNewProducts,
        placed,
        previousPlaced,
        delivered,
        previousDelivered,
        cancelled,
        previousCancelled,
        lowStockCount
    ] = await Promise.all([
        sumRevenue(paidMatch(start, end)),
        sumRevenue(paidMatch(prevStart, prevEnd)),
        countOrders(inWindow(start, end)),
        countOrders(inWindow(prevStart, prevEnd)),
        Users.countDocuments({ role: 'user' }),
        Users.countDocuments({ role: 'user', createdAt: { $gte: start, $lte: end } }),
        Users.countDocuments({ role: 'user', createdAt: { $gte: prevStart, $lte: prevEnd } }),
        Products.countDocuments({}),
        Products.countDocuments({ createdAt: { $gte: start, $lte: end } }),
        Products.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }),
        countOrders({ orderStatus: 'Placed', ...inWindow(start, end) }),
        countOrders({ orderStatus: 'Placed', ...inWindow(prevStart, prevEnd) }),
        countOrders({ orderStatus: 'Delivered', ...inWindow(start, end) }),
        countOrders({ orderStatus: 'Delivered', ...inWindow(prevStart, prevEnd) }),
        countOrders({ orderStatus: 'Cancelled', ...inWindow(start, end) }),
        countOrders({ orderStatus: 'Cancelled', ...inWindow(prevStart, prevEnd) }),
        countLowStock(lowStock)
    ]);

    const aov = revenue.count ? roundMoney(revenue.total / revenue.count) : 0;
    const previousAov = previousRevenue.count ? roundMoney(previousRevenue.total / previousRevenue.count) : 0;

    return {
        revenue: {
            value: revenue.total,
            orders: revenue.count,
            growth: growthPercent(revenue.total, previousRevenue.total),
            basis: 'Paid orders that are not cancelled. Pending and failed payments are excluded.'
        },
        orders: {
            value: orders,
            growth: growthPercent(orders, previousOrders)
        },
        customers: {
            value: customers,
            newInPeriod: newCustomers,
            growth: growthPercent(newCustomers, previousNewCustomers),
            basis: 'Total is every registered customer. Growth compares new registrations with the previous period.'
        },
        products: {
            value: products,
            newInPeriod: newProducts,
            growth: growthPercent(newProducts, previousNewProducts),
            basis: 'Total is the current catalog. Growth compares products created in each period.'
        },
        placedOrders: {
            value: placed,
            growth: growthPercent(placed, previousPlaced),
            status: 'Placed',
            basis: 'Existing order status Placed. There is no separate Pending status.'
        },
        lowStock: {
            value: lowStockCount,
            threshold: lowStock,
            growth: null,
            basis: 'Current size stock at or below the threshold. This is a live snapshot, not a historical stock count.'
        },
        delivered: {
            value: delivered,
            growth: growthPercent(delivered, previousDelivered)
        },
        cancelled: {
            value: cancelled,
            growth: growthPercent(cancelled, previousCancelled)
        },
        averageOrderValue: {
            value: aov,
            growth: growthPercent(aov, previousAov)
        }
    };
}

async function countLowStock(threshold) {
    const [row] = await Products.aggregate([
        {
            $project: {
                lowSizes: {
                    $size: {
                        $filter: {
                            input: { $ifNull: ['$sizeStock', []] },
                            as: 'size',
                            cond: {
                                $and: [
                                    { $gt: ['$$size.stock', 0] },
                                    { $lte: ['$$size.stock', threshold] }
                                ]
                            }
                        }
                    }
                },
                quantity: {
                    $cond: [
                        { $gt: [{ $size: { $ifNull: ['$sizeStock', []] } }, 0] },
                        { $sum: '$sizeStock.stock' },
                        { $ifNull: ['$totalStock', 0] }
                    ]
                }
            }
        },
        {
            $match: {
                $or: [
                    { lowSizes: { $gt: 0 } },
                    { quantity: { $gt: 0, $lte: threshold } }
                ]
            }
        },
        { $count: 'count' }
    ]);
    return row?.count || 0;
}

function groupFormat(granularity) {
    if (granularity === 'month') {
        return '%Y-%m';
    }
    return '%Y-%m-%d';
}

async function seriesFor(match, granularity) {
    const unit = granularity === 'month' ? 'month' : granularity === 'week' ? 'week' : 'day';
    const rows = await Orders.aggregate([
        { $match: match },
        { $addFields: { orderDate: orderDateExpression() } },
        {
            $addFields: {
                bucket: {
                    $dateTrunc: {
                        date: '$orderDate',
                        unit,
                        timezone: TZ,
                        startOfWeek: 'monday'
                    }
                }
            }
        },
        {
            $group: {
                _id: {
                    $dateToString: {
                        format: groupFormat(granularity),
                        date: '$bucket',
                        timezone: TZ
                    }
                },
                revenue: { $sum: { $ifNull: ['$totalAmount', 0] } },
                orders: { $sum: 1 }
            }
        },
        { $sort: { _id: 1 } }
    ]);
    return rows.map((row) => ({
        label: row._id,
        revenue: roundMoney(row.revenue),
        orders: row.orders
    }));
}

async function getSales(query) {
    const current = await sumRevenue(paidMatch(query.start, query.end));
    const previous = await sumRevenue(paidMatch(query.prevStart, query.prevEnd));
    const currentOrders = await countOrders(inWindow(query.start, query.end));
    const previousOrders = await countOrders(inWindow(query.prevStart, query.prevEnd));
    const revenueSeries = await seriesFor(paidMatch(query.start, query.end), query.granularity);
    const orderSeries = await seriesFor(inWindow(query.start, query.end), query.granularity);
    const merged = fillSeries(query.start, query.end, query.granularity, revenueSeries).map((point) => {
        const orders = orderSeries.find((row) => row.label === point.label);
        return {
            label: point.label,
            revenue: point.revenue,
            orders: orders?.orders || 0
        };
    });
    const aov = current.count ? roundMoney(current.total / current.count) : 0;
    const previousAov = previous.count ? roundMoney(previous.total / previous.count) : 0;

    return {
        granularity: query.granularity,
        series: merged,
        current: {
            revenue: current.total,
            paidOrders: current.count,
            orders: currentOrders,
            averageOrderValue: aov
        },
        previous: {
            revenue: previous.total,
            paidOrders: previous.count,
            orders: previousOrders,
            averageOrderValue: previousAov
        },
        growth: {
            revenue: growthPercent(current.total, previous.total),
            orders: growthPercent(currentOrders, previousOrders),
            averageOrderValue: growthPercent(aov, previousAov)
        }
    };
}

async function getOrders(query) {
    const match = inWindow(query.start, query.end);
    const [statusRows, paymentRows, methodRows, recent, total] = await Promise.all([
        Orders.aggregate([
            { $match: match },
            { $group: { _id: '$orderStatus', count: { $sum: 1 } } }
        ]),
        Orders.aggregate([
            { $match: match },
            { $group: { _id: '$paymentStatus', count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$totalAmount', 0] } } } }
        ]),
        Orders.aggregate([
            { $match: match },
            { $group: { _id: '$paymentMethod', count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$totalAmount', 0] } } } }
        ]),
        Orders.aggregate([
            { $match: match },
            { $addFields: { orderDate: orderDateExpression() } },
            { $sort: { orderDate: -1 } },
            { $skip: (query.page - 1) * query.limit },
            { $limit: query.limit },
            {
                $lookup: {
                    from: Users.collection.collectionName,
                    localField: 'userId',
                    foreignField: '_id',
                    as: 'customer'
                }
            },
            { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    orderId: '$_id',
                    customerName: {
                        $ifNull: [
                            '$customer.name',
                            {
                                $ifNull: [
                                    '$shippingAddress.fullName',
                                    {
                                        $trim: {
                                            input: {
                                                $concat: [
                                                    { $ifNull: ['$shippingAddress.firstName', ''] },
                                                    ' ',
                                                    { $ifNull: ['$shippingAddress.lastName', ''] }
                                                ]
                                            }
                                        }
                                    }
                                ]
                            }
                        ]
                    },
                    orderDate: '$orderDate',
                    totalAmount: { $ifNull: ['$totalAmount', 0] },
                    paymentMethod: { $ifNull: ['$paymentMethod', ''] },
                    paymentStatus: { $ifNull: ['$paymentStatus', ''] },
                    orderStatus: { $ifNull: ['$orderStatus', ''] }
                }
            }
        ]),
        Orders.countDocuments(match)
    ]);

    const daily = await seriesFor(match, 'day');

    return {
        statuses: ORDER_STATUSES.map((status) => ({
            status,
            count: statusRows.find((row) => row._id === status)?.count || 0
        })),
        paymentStatuses: PAYMENT_STATUSES.map((status) => {
            const row = paymentRows.find((item) => item._id === status);
            return { status, count: row?.count || 0, amount: roundMoney(row?.amount) };
        }),
        paymentMethods: PAYMENT_METHODS.map((method) => {
            const row = methodRows.find((item) => item._id === method);
            return { method, count: row?.count || 0, amount: roundMoney(row?.amount) };
        }),
        daily,
        recent: recent.map((row) => ({
            ...row,
            orderId: String(row.orderId),
            customerName: row.customerName || 'Unknown customer',
            totalAmount: roundMoney(row.totalAmount)
        })),
        pagination: {
            page: query.page,
            limit: query.limit,
            total
        }
    };
}

async function productSales(query) {
    return Orders.aggregate([
        { $match: paidMatch(query.start, query.end) },
        { $unwind: '$items' },
        {
            $group: {
                _id: '$items.productId',
                units: { $sum: { $ifNull: ['$items.quantity', 0] } },
                revenue: {
                    $sum: {
                        $ifNull: [
                            '$items.productAmount',
                            { $multiply: [{ $ifNull: ['$items.quantity', 0] }, { $ifNull: ['$items.price', 0] }] }
                        ]
                    }
                },
                nameFromOrder: { $first: '$items.productName' }
            }
        },
        {
            $lookup: {
                from: Products.collection.collectionName,
                localField: '_id',
                foreignField: '_id',
                as: 'product'
            }
        },
        { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
        {
            $lookup: {
                from: 'categories',
                localField: 'product.category',
                foreignField: '_id',
                as: 'category'
            }
        },
        { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
        {
            $project: {
                productId: '$_id',
                productName: { $ifNull: ['$product.productName', '$nameFromOrder'] },
                image: '$product.images',
                sku: '$product.sku',
                category: '$category.categoryName',
                unitsSold: '$units',
                revenue: '$revenue',
                availableStock: {
                    $cond: [
                        { $gt: [{ $size: { $ifNull: ['$product.sizeStock', []] } }, 0] },
                        { $sum: '$product.sizeStock.stock' },
                        { $ifNull: ['$product.totalStock', 0] }
                    ]
                }
            }
        }
    ]);
}

async function getProducts(query) {
    const sales = await productSales(query);
    const soldIds = sales.map((row) => row._id).filter(Boolean);
    const [zeroSales, wishlist, totalWishlistItems] = await Promise.all([
        Products.aggregate([
            { $match: soldIds.length ? { _id: { $nin: soldIds } } : {} },
            { $sort: { createdAt: -1 } },
            { $limit: 8 },
            {
                $lookup: {
                    from: 'categories',
                    localField: 'category',
                    foreignField: '_id',
                    as: 'categoryDoc'
                }
            },
            { $unwind: { path: '$categoryDoc', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    productId: '$_id',
                    productName: 1,
                    image: '$images',
                    sku: 1,
                    category: '$categoryDoc.categoryName',
                    unitsSold: { $literal: 0 },
                    revenue: { $literal: 0 },
                    availableStock: {
                        $cond: [
                            { $gt: [{ $size: { $ifNull: ['$sizeStock', []] } }, 0] },
                            { $sum: '$sizeStock.stock' },
                            { $ifNull: ['$totalStock', 0] }
                        ]
                    }
                }
            }
        ]),
        Wishlist.aggregate([
            { $group: { _id: '$productId', wishlists: { $sum: 1 } } },
            { $sort: { wishlists: -1 } },
            { $limit: 5 },
            {
                $lookup: {
                    from: Products.collection.collectionName,
                    localField: '_id',
                    foreignField: '_id',
                    as: 'product'
                }
            },
            { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    productId: '$_id',
                    productName: '$product.productName',
                    image: '$product.images',
                    sku: '$product.sku',
                    wishlists: 1
                }
            }
        ]),
        Wishlist.countDocuments({})
    ]);

    const categoryMap = new Map();
    sales.forEach((row) => {
        const name = row.category || 'Uncategorised';
        const current = categoryMap.get(name) || { category: name, unitsSold: 0, revenue: 0 };
        current.unitsSold += row.unitsSold || 0;
        current.revenue += row.revenue || 0;
        categoryMap.set(name, current);
    });

    const ranked = sales
        .map((row) => ({
            productId: row.productId ? String(row.productId) : null,
            productName: row.productName || 'Unknown product',
            image: row.image || '',
            sku: row.sku || '',
            category: row.category || '',
            unitsSold: row.unitsSold || 0,
            revenue: roundMoney(row.revenue),
            availableStock: row.availableStock || 0
        }))
        .sort((a, b) => b.unitsSold - a.unitsSold);

    const totalRevenue = ranked.reduce((sum, row) => sum + row.revenue, 0);

    return {
        basis: 'Units and revenue come from paid, non-cancelled orders in the selected period.',
        topSelling: ranked.slice(0, 5),
        highestRevenue: [...ranked].sort((a, b) => b.revenue - a.revenue).slice(0, 5),
        categories: [...categoryMap.values()]
            .map((row) => ({ ...row, revenue: roundMoney(row.revenue) }))
            .sort((a, b) => b.revenue - a.revenue)
            .slice(0, 6),
        contribution: ranked.slice(0, 6).map((row) => ({
            productName: row.productName,
            revenue: row.revenue,
            share: totalRevenue ? Number(((row.revenue / totalRevenue) * 100).toFixed(1)) : 0
        })),
        zeroSales: zeroSales.map((row) => ({
            ...row,
            productId: String(row.productId),
            productName: row.productName || 'Unknown product',
            image: row.image || '',
            sku: row.sku || '',
            category: row.category || ''
        })),
        wishlisted: wishlist.map((row) => ({
            productId: row.productId ? String(row.productId) : null,
            productName: row.productName || 'Unknown product',
            image: row.image || '',
            sku: row.sku || '',
            wishlists: row.wishlists || 0
        })),
        totalWishlistItems
    };
}

async function getInventory(query) {
    const products = await Products.aggregate([
        {
            $lookup: {
                from: 'warehouses',
                localField: 'warehouse',
                foreignField: '_id',
                as: 'warehouseDoc'
            }
        },
        { $unwind: { path: '$warehouseDoc', preserveNullAndEmptyArrays: true } },
        {
            $project: {
                productName: 1,
                images: 1,
                sku: 1,
                colors: 1,
                updatedAt: 1,
                totalStock: 1,
                sizeStock: 1,
                warehouse: '$warehouseDoc.warehouseName',
                quantity: {
                    $cond: [
                        { $gt: [{ $size: { $ifNull: ['$sizeStock', []] } }, 0] },
                        { $sum: '$sizeStock.stock' },
                        { $ifNull: ['$totalStock', 0] }
                    ]
                }
            }
        }
    ]);

    let totalStock = 0;
    let outOfStock = 0;
    const lowStock = [];
    const outOfStockProducts = [];

    products.forEach((product) => {
        const quantity = product.quantity || 0;
        totalStock += quantity;
        const sizes = product.sizeStock?.length
            ? product.sizeStock
            : [{ size: 'All', stock: quantity }];
        if (quantity === 0) {
            outOfStock += 1;
            outOfStockProducts.push({
                productId: String(product._id),
                productName: product.productName,
                image: product.images || '',
                sku: product.sku || '',
                warehouse: product.warehouse || '',
                colors: product.colors || [],
                quantity: 0
            });
        }
        sizes.forEach((size) => {
            const stock = Number(size.stock) || 0;
            if (stock > 0 && stock <= query.lowStock) {
                lowStock.push({
                    productId: String(product._id),
                    productName: product.productName,
                    image: product.images || '',
                    sku: product.sku || '',
                    size: size.size,
                    colors: product.colors || [],
                    warehouse: product.warehouse || '',
                    quantity: stock
                });
            }
        });
    });

    const recentlyUpdated = [...products]
        .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
        .slice(0, 6)
        .map((product) => ({
            productId: String(product._id),
            productName: product.productName,
            image: product.images || '',
            sku: product.sku || '',
            warehouse: product.warehouse || '',
            quantity: product.quantity || 0,
            updatedAt: product.updatedAt
        }));

    return {
        basis: 'Available quantity is the sum of sizeStock. totalStock is used only when a product has no size rows.',
        totalStock,
        lowStockCount: new Set(lowStock.map((row) => row.productId)).size,
        outOfStockCount: outOfStock,
        threshold: query.lowStock,
        lowStock: lowStock.sort((a, b) => a.quantity - b.quantity).slice(0, 12),
        outOfStock: outOfStockProducts.slice(0, 8),
        recentlyUpdated
    };
}

async function getCustomers(query) {
    const [newCustomers, previousNew, registrationRows, buyerFacet] = await Promise.all([
        Users.countDocuments({ role: 'user', createdAt: { $gte: query.start, $lte: query.end } }),
        Users.countDocuments({ role: 'user', createdAt: { $gte: query.prevStart, $lte: query.prevEnd } }),
        Users.aggregate([
            { $match: { role: 'user', createdAt: { $gte: query.start, $lte: query.end } } },
            {
                $group: {
                    _id: {
                        $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ }
                    },
                    count: { $sum: 1 }
                }
            },
            { $sort: { _id: 1 } }
        ]),
        Orders.aggregate([
            { $match: paidMatch(query.start, query.end) },
            {
                $group: {
                    _id: '$userId',
                    orders: { $sum: 1 },
                    spend: { $sum: { $ifNull: ['$totalAmount', 0] } },
                    lastOrder: { $max: orderDateExpression() }
                }
            },
            {
                $facet: {
                    stats: [
                        {
                            $group: {
                                _id: null,
                                customers: { $sum: 1 },
                                returning: { $sum: { $cond: [{ $gte: ['$orders', 2] }, 1, 0] } },
                                orders: { $sum: '$orders' }
                            }
                        }
                    ],
                    top: [
                        { $sort: { spend: -1 } },
                        { $limit: 8 },
                        {
                            $lookup: {
                                from: Users.collection.collectionName,
                                localField: '_id',
                                foreignField: '_id',
                                as: 'customer'
                            }
                        },
                        { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },
                        {
                            $project: {
                                name: '$customer.name',
                                email: '$customer.email',
                                orders: 1,
                                spend: 1,
                                lastOrder: 1
                            }
                        }
                    ]
                }
            }
        ])
    ]);

    const stats = buyerFacet[0]?.stats[0] || { customers: 0, returning: 0, orders: 0 };
    const buyers = stats.customers || 0;
    return {
        totalRegistered: await Users.countDocuments({ role: 'user' }),
        newCustomers,
        newCustomersGrowth: growthPercent(newCustomers, previousNew),
        returningCustomers: stats.returning || 0,
        repeatPurchaseRate: buyers ? Number((((stats.returning || 0) / buyers) * 100).toFixed(1)) : 0,
        averageOrdersPerCustomer: buyers ? Number(((stats.orders || 0) / buyers).toFixed(2)) : 0,
        registrationTrend: registrationRows.map((row) => ({ label: row._id, count: row.count })),
        topCustomers: (buyerFacet[0]?.top || []).map((row) => ({
            name: row.name || 'Unknown customer',
            email: row.email || '',
            orders: row.orders || 0,
            spend: roundMoney(row.spend),
            lastOrder: row.lastOrder
        })),
        basis: 'Purchase totals include paid, non-cancelled orders only. Phone numbers and addresses are not returned.'
    };
}

async function getPayments(query) {
    const match = inWindow(query.start, query.end);
    const [rows, gross] = await Promise.all([
        Orders.aggregate([
            { $match: match },
            {
                $group: {
                    _id: { paymentStatus: '$paymentStatus', paymentMethod: '$paymentMethod', orderStatus: '$orderStatus' },
                    count: { $sum: 1 },
                    amount: { $sum: { $ifNull: ['$totalAmount', 0] } }
                }
            }
        ]),
        Orders.aggregate([
            { $match: { orderStatus: { $ne: 'Cancelled' }, ...match } },
            { $group: { _id: null, amount: { $sum: { $ifNull: ['$totalAmount', 0] } }, count: { $sum: 1 } } }
        ])
    ]);

    const sumWhere = (predicate) => rows.reduce((acc, row) => {
        if (!predicate(row._id)) {
            return acc;
        }
        acc.count += row.count;
        acc.amount += row.amount;
        return acc;
    }, { count: 0, amount: 0 });

    const successful = sumWhere((row) => row.paymentStatus === 'Paid' && row.orderStatus !== 'Cancelled');
    const pending = sumWhere((row) => row.paymentStatus === 'Pending' && row.orderStatus !== 'Cancelled');
    const failed = sumWhere((row) => row.paymentStatus === 'Failed');
    const cod = sumWhere((row) => row.paymentMethod === 'COD' && row.orderStatus !== 'Cancelled');
    const online = sumWhere((row) => row.paymentMethod === 'Online' && row.orderStatus !== 'Cancelled');

    return {
        successful: { count: successful.count, amount: roundMoney(successful.amount) },
        pending: { count: pending.count, amount: roundMoney(pending.amount) },
        failed: { count: failed.count, amount: roundMoney(failed.amount) },
        cod: { count: cod.count, amount: roundMoney(cod.amount) },
        online: { count: online.count, amount: roundMoney(online.amount) },
        grossSales: roundMoney(gross[0]?.amount),
        netRevenue: roundMoney(successful.amount),
        profit: null,
        refundAmount: null,
        discountAmount: null,
        shippingCharges: null,
        basis: 'Net revenue is paid and not cancelled. Gross sales are non-cancelled orders, including unpaid orders. Profit, refunds, discounts and shipping charges are not stored.'
    };
}

async function getInsights(query) {
    const [wishlistCount, openCarts, shipping, ratings, recentProducts, recentOrders] = await Promise.all([
        Wishlist.countDocuments({}),
        Cart.aggregate([
            {
                $lookup: {
                    from: Products.collection.collectionName,
                    localField: 'productId',
                    foreignField: '_id',
                    as: 'product'
                }
            },
            { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
            {
                $group: {
                    _id: null,
                    carts: { $sum: 1 },
                    value: {
                        $sum: {
                            $multiply: [
                                { $ifNull: ['$quantity', 0] },
                                sellingPriceExpression('product')
                            ]
                        }
                    }
                }
            }
        ]),
        Orders.aggregate([
            { $match: inWindow(query.start, query.end) },
            {
                $group: {
                    _id: '$orderStatus',
                    count: { $sum: 1 },
                    hours: {
                        $avg: {
                            $cond: [
                                { $eq: ['$orderStatus', 'Delivered'] },
                                {
                                    $divide: [
                                        { $subtract: ['$updatedAt', orderDateExpression()] },
                                        1000 * 60 * 60
                                    ]
                                },
                                null
                            ]
                        }
                    }
                }
            }
        ]),
        Products.aggregate([
            { $match: { 'rating.count': { $gt: 0 } } },
            {
                $group: {
                    _id: null,
                    reviews: { $sum: '$rating.count' },
                    weighted: { $sum: { $multiply: ['$rating.average', '$rating.count'] } }
                }
            }
        ]),
        Products.find({}, { productName: 1, sku: 1, updatedAt: 1 })
            .sort({ updatedAt: -1 })
            .limit(5)
            .lean(),
        Orders.find(
            { $expr: { $gt: ['$updatedAt', '$createdAt'] } },
            { orderStatus: 1, paymentStatus: 1, updatedAt: 1, totalAmount: 1 }
        )
            .sort({ updatedAt: -1 })
            .limit(5)
            .lean()
    ]);

    const delivered = shipping.find((row) => row._id === 'Delivered');
    const averageHours = delivered?.hours;
    const lowRated = await Products.find(
        { 'rating.count': { $gt: 0 }, 'rating.average': { $lte: 3 } },
        { productName: 1, images: 1, sku: 1, rating: 1 }
    )
        .sort({ 'rating.average': 1 })
        .limit(5)
        .lean();

    return {
        wishlist: {
            totalItems: wishlistCount
        },
        openCarts: {
            count: openCarts[0]?.carts || 0,
            estimatedValue: roundMoney(openCarts[0]?.value),
            basis: 'Current cart rows and current product prices. This is not an abandoned-cart rate.'
        },
        shipping: {
            awaitingShipment: (shipping.find((row) => row._id === 'Placed')?.count || 0)
                + (shipping.find((row) => row._id === 'Processing')?.count || 0),
            shipped: shipping.find((row) => row._id === 'Shipped')?.count || 0,
            delivered: delivered?.count || 0,
            averageDeliveryHours: averageHours && averageHours >= (1 / 60) ? Number(averageHours.toFixed(1)) : null,
            basis: 'Average delivery time uses updatedAt minus placedAt for Delivered orders. It is omitted when the document was never updated after creation.'
        },
        ratings: {
            totalReviews: ratings[0]?.reviews || 0,
            averageRating: ratings[0]?.reviews
                ? Number((ratings[0].weighted / ratings[0].reviews).toFixed(2))
                : null,
            lowRated: lowRated.map((product) => ({
                productId: String(product._id),
                productName: product.productName,
                image: product.images || '',
                sku: product.sku || '',
                average: product.rating?.average || 0,
                count: product.rating?.count || 0
            }))
        },
        recentUpdates: {
            products: recentProducts.map((product) => ({
                productId: String(product._id),
                productName: product.productName,
                sku: product.sku || '',
                updatedAt: product.updatedAt
            })),
            orders: recentOrders.map((order) => ({
                orderId: String(order._id),
                orderStatus: order.orderStatus,
                paymentStatus: order.paymentStatus,
                totalAmount: roundMoney(order.totalAmount),
                updatedAt: order.updatedAt
            }))
        }
    };
}

function expiryDateExpression() {
    return {
        $cond: [
            { $eq: ['$status', 'trial'] },
            '$trialExpiryDate',
            { $ifNull: ['$paidExpiryDate', '$trialExpiryDate'] }
        ]
    };
}

async function membershipSeries(Model, match, dateField, granularity, valueExpr) {
    const unit = granularity === 'month' ? 'month' : granularity === 'week' ? 'week' : 'day';
    const rows = await Model.aggregate([
        { $match: match },
        {
            $addFields: {
                bucket: {
                    $dateTrunc: {
                        date: `$${dateField}`,
                        unit,
                        timezone: TZ,
                        startOfWeek: 'monday'
                    }
                }
            }
        },
        {
            $group: {
                _id: {
                    $dateToString: {
                        format: groupFormat(granularity),
                        date: '$bucket',
                        timezone: TZ
                    }
                },
                value: valueExpr
            }
        },
        { $sort: { _id: 1 } }
    ]);
    return rows.map((row) => ({ label: row._id, value: row.value }));
}

async function paidMembershipRevenue(start, end) {
    const [row] = await MembershipPayment.aggregate([
        {
            $match: {
                status: 'paid',
                $or: [
                    { paidAt: { $gte: start, $lte: end } },
                    { paidAt: null, createdAt: { $gte: start, $lte: end } }
                ]
            }
        },
        { $group: { _id: null, total: { $sum: { $ifNull: ['$amount', 0] } }, count: { $sum: 1 } } }
    ]);
    return { total: roundMoney(row?.total || 0), count: row?.count || 0 };
}

async function getMembership(query) {
    await membershipService.expireDueMemberships();

    const now = new Date();
    const in7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const in30 = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const eligible = ['trial', 'active', 'pending_payment'];

    const [
        total,
        previousTotal,
        active,
        previousActive,
        trial,
        previousTrial,
        expired,
        previousExpired,
        cancelled,
        pending,
        newMembers,
        previousNewMembers,
        newTrials,
        previousNewTrials,
        newPaid,
        previousNewPaid,
        newlyExpired,
        previousNewlyExpired,
        revenue,
        previousRevenue,
        lifetimeRevenue,
        statusRows,
        registrationRows,
        revenueRows,
        expiryFacet,
        recent
    ] = await Promise.all([
        Membership.countDocuments({}),
        Membership.countDocuments({ createdAt: { $lte: query.prevEnd } }),
        Membership.countDocuments({ status: 'active' }),
        Membership.countDocuments({ status: 'active', createdAt: { $lte: query.prevEnd } }),
        Membership.countDocuments({ status: 'trial' }),
        Membership.countDocuments({ status: 'trial', createdAt: { $lte: query.prevEnd } }),
        Membership.countDocuments({ status: 'expired' }),
        Membership.countDocuments({ status: 'expired', createdAt: { $lte: query.prevEnd } }),
        Membership.countDocuments({ status: 'cancelled' }),
        Membership.countDocuments({ status: 'pending_payment' }),
        Membership.countDocuments({ createdAt: { $gte: query.start, $lte: query.end } }),
        Membership.countDocuments({ createdAt: { $gte: query.prevStart, $lte: query.prevEnd } }),
        Membership.countDocuments({ status: 'trial', trialStartDate: { $gte: query.start, $lte: query.end } }),
        Membership.countDocuments({ status: 'trial', trialStartDate: { $gte: query.prevStart, $lte: query.prevEnd } }),
        MembershipPayment.countDocuments({
            status: 'paid',
            $or: [
                { paidAt: { $gte: query.start, $lte: query.end } },
                { paidAt: null, createdAt: { $gte: query.start, $lte: query.end } }
            ]
        }),
        MembershipPayment.countDocuments({
            status: 'paid',
            $or: [
                { paidAt: { $gte: query.prevStart, $lte: query.prevEnd } },
                { paidAt: null, createdAt: { $gte: query.prevStart, $lte: query.prevEnd } }
            ]
        }),
        Membership.countDocuments({
            status: 'expired',
            $or: [
                { paidExpiryDate: { $gte: query.start, $lte: query.end } },
                { paidExpiryDate: null, trialExpiryDate: { $gte: query.start, $lte: query.end } }
            ]
        }),
        Membership.countDocuments({
            status: 'expired',
            $or: [
                { paidExpiryDate: { $gte: query.prevStart, $lte: query.prevEnd } },
                { paidExpiryDate: null, trialExpiryDate: { $gte: query.prevStart, $lte: query.prevEnd } }
            ]
        }),
        paidMembershipRevenue(query.start, query.end),
        paidMembershipRevenue(query.prevStart, query.prevEnd),
        MembershipPayment.aggregate([
            { $match: { status: 'paid' } },
            { $group: { _id: null, total: { $sum: { $ifNull: ['$amount', 0] } } } }
        ]),
        Membership.aggregate([
            { $group: { _id: '$status', count: { $sum: 1 } } }
        ]),
        membershipSeries(
            Membership,
            { createdAt: { $gte: query.start, $lte: query.end } },
            'createdAt',
            query.granularity,
            { $sum: 1 }
        ),
        MembershipPayment.aggregate([
            {
                $match: {
                    status: 'paid',
                    $or: [
                        { paidAt: { $gte: query.start, $lte: query.end } },
                        { paidAt: null, createdAt: { $gte: query.start, $lte: query.end } }
                    ]
                }
            },
            { $addFields: { paidDate: { $ifNull: ['$paidAt', '$createdAt'] } } },
            {
                $addFields: {
                    bucket: {
                        $dateTrunc: {
                            date: '$paidDate',
                            unit: query.granularity === 'month' ? 'month' : query.granularity === 'week' ? 'week' : 'day',
                            timezone: TZ,
                            startOfWeek: 'monday'
                        }
                    }
                }
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: groupFormat(query.granularity),
                            date: '$bucket',
                            timezone: TZ
                        }
                    },
                    value: { $sum: { $ifNull: ['$amount', 0] } }
                }
            },
            { $sort: { _id: 1 } }
        ]),
        Membership.aggregate([
            { $addFields: { expiryDate: expiryDateExpression() } },
            {
                $facet: {
                    expired: [{ $match: { status: 'expired' } }, { $count: 'count' }],
                    cancelled: [{ $match: { status: 'cancelled' } }, { $count: 'count' }],
                    expiring7: [{
                        $match: {
                            status: { $in: eligible },
                            expiryDate: { $gt: now, $lte: in7 }
                        }
                    }, { $count: 'count' }],
                    expiring30: [{
                        $match: {
                            status: { $in: eligible },
                            expiryDate: { $gt: in7, $lte: in30 }
                        }
                    }, { $count: 'count' }],
                    later: [{
                        $match: {
                            status: { $in: eligible },
                            expiryDate: { $gt: in30 }
                        }
                    }, { $count: 'count' }],
                    upcoming: [
                        {
                            $match: {
                                status: { $in: eligible },
                                expiryDate: { $gt: now, $lte: in30 }
                            }
                        },
                        { $sort: { expiryDate: 1 } },
                        { $limit: 8 },
                        {
                            $lookup: {
                                from: Users.collection.collectionName,
                                localField: 'userId',
                                foreignField: '_id',
                                as: 'user'
                            }
                        },
                        { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
                        {
                            $lookup: {
                                from: MembershipPlan.collection.collectionName,
                                localField: 'planId',
                                foreignField: '_id',
                                as: 'plan'
                            }
                        },
                        { $unwind: { path: '$plan', preserveNullAndEmptyArrays: true } },
                        {
                            $project: {
                                membershipId: 1,
                                status: 1,
                                membershipType: 1,
                                expiryDate: 1,
                                name: '$user.name',
                                email: '$user.email',
                                planName: '$plan.name'
                            }
                        }
                    ]
                }
            }
        ]),
        Membership.find({ createdAt: { $gte: query.start, $lte: query.end } })
            .populate('userId', 'name email')
            .populate('planId', 'name')
            .sort({ createdAt: -1 })
            .limit(8)
            .lean()
    ]);

    const statusMap = Object.fromEntries((statusRows || []).map((row) => [row._id, row.count]));
    const expiry = expiryFacet[0] || {};
    const overview = {
        expired: expiry.expired?.[0]?.count || 0,
        cancelled: expiry.cancelled?.[0]?.count || 0,
        expiring7: expiry.expiring7?.[0]?.count || 0,
        expiring30: expiry.expiring30?.[0]?.count || 0,
        later: expiry.later?.[0]?.count || 0
    };

    return {
        totalMembers: {
            value: total,
            newInPeriod: newMembers,
            growth: growthPercent(newMembers, previousNewMembers),
            basis: 'Every stored membership record. Growth compares new memberships created in each period.'
        },
        active: {
            value: active,
            newInPeriod: newPaid,
            growth: growthPercent(newPaid, previousNewPaid),
            basis: 'Current memberships with status active. Growth compares paid membership payments in each period.'
        },
        trial: {
            value: trial,
            newInPeriod: newTrials,
            growth: growthPercent(newTrials, previousNewTrials),
            basis: 'Current free-trial memberships. Growth compares trials started in each period.'
        },
        expired: {
            value: expired,
            newInPeriod: newlyExpired,
            growth: growthPercent(newlyExpired, previousNewlyExpired),
            basis: 'Current expired memberships after due records are refreshed. Growth compares expiries dated in each period.'
        },
        revenue: {
            value: revenue.total,
            payments: revenue.count,
            lifetime: roundMoney(lifetimeRevenue[0]?.total || 0),
            growth: growthPercent(revenue.total, previousRevenue.total),
            basis: 'Paid membership payments in the selected period. Failed, pending and cancelled payments are excluded.'
        },
        cancelled,
        pending,
        previousTotal,
        previousActive,
        previousTrial,
        previousExpired,
        statuses: ['trial', 'active', 'expired', 'cancelled', 'pending_payment'].map((status) => ({
            status,
            count: statusMap[status] || 0
        })),
        registrationTrend: fillSeries(
            query.start,
            query.end,
            query.granularity,
            registrationRows.map((row) => ({ label: row.label, orders: row.value, revenue: 0 }))
        ).map((point) => ({ label: point.label, count: point.orders })),
        revenueTrend: fillSeries(
            query.start,
            query.end,
            query.granularity,
            revenueRows.map((row) => ({ label: row._id || row.label, revenue: roundMoney(row.value), orders: 0 }))
        ).map((point) => ({ label: point.label, revenue: point.revenue })),
        expiryOverview: [
            { label: 'Expired', count: overview.expired },
            { label: 'Next 7 days', count: overview.expiring7 },
            { label: '8-30 days', count: overview.expiring30 },
            { label: 'After 30 days', count: overview.later },
            { label: 'Cancelled', count: overview.cancelled }
        ],
        upcomingExpiries: (expiry.upcoming || []).map((row) => ({
            membershipId: row.membershipId,
            name: row.name || 'Unknown customer',
            email: row.email || '',
            status: row.status,
            planName: row.planName || (row.status === 'trial' ? 'Free Trial' : '—'),
            expiryDate: row.expiryDate
        })),
        recent: (recent || []).map((row) => ({
            membershipId: row.membershipId,
            name: row.userId?.name || 'Unknown customer',
            email: row.userId?.email || '',
            status: row.status,
            membershipType: row.membershipType,
            planName: row.planId?.name || (row.status === 'trial' || row.membershipType === 'trial' ? 'Free Trial' : '—'),
            createdAt: row.createdAt,
            expiryDate: row.status === 'trial' ? row.trialExpiryDate : (row.paidExpiryDate || row.trialExpiryDate)
        })),
        granularity: query.granularity
    };
}

async function getDashboard(query) {
    const [summary, sales, orders, products, inventory, customers, payments, insights, membership] = await Promise.all([
        getSummary(query),
        getSales(query),
        getOrders(query),
        getProducts(query),
        getInventory(query),
        getCustomers(query),
        getPayments(query),
        getInsights(query),
        getMembership(query)
    ]);

    return {
        range: {
            preset: query.preset,
            start: query.start,
            end: query.end,
            previousStart: query.prevStart,
            previousEnd: query.prevEnd,
            granularity: query.granularity
        },
        summary,
        sales,
        orders,
        products,
        inventory,
        customers,
        payments,
        insights,
        membership,
        unavailable: UNAVAILABLE
    };
}

module.exports = {
    getSummary,
    getSales,
    getOrders,
    getProducts,
    getInventory,
    getCustomers,
    getPayments,
    getInsights,
    getMembership,
    getDashboard
};
