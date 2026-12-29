const express = require('express');
const router = express.Router();
const Orders = require('../model/placeOrderModel');
const appSettingsService = require('../services/appSettingsService');

async function assertOrderAllowed(body = {}) {
    const settings = await appSettingsService.getSettings();
    const method = String(body.paymentMethod || '');
    if (method === 'COD' && settings.enableCod === false) {
        const error = new Error('Cash on Delivery is currently disabled');
        error.status = 400;
        throw error;
    }
    if (method === 'Online' && settings.enableOnline === false) {
        const error = new Error('Online payments are currently disabled');
        error.status = 400;
        throw error;
    }
    if (Number(body.totalAmount || 0) < Number(settings.minOrderAmount || 0)) {
        const error = new Error(`Minimum order amount is ${settings.currencySymbol || ''}${settings.minOrderAmount}`);
        error.status = 400;
        throw error;
    }
}

// Order placed Post for Users
router.post("/post/order", async (req, res) => {
    try {
        await assertOrderAllowed(req.body);
        const newOrders = new Orders(req.body);
        console.log('newOrders: ', newOrders);
        await newOrders.save();
        return res.status(200).json({ message: 'Order placed successfully', code: 200, success: true, result: newOrders })
    }
    catch (error) {
        const status = error.status || 500;
        return res.status(status).json({ message: status === 500 ? 'Server Error' : error.message, success: false, code: status });
    }
})

// Get Orders (for users)
router.get("/getById/orderByUser/:id", async (req, res) => {
    const orderId = res.params.id;
    try {
        const orderListById = await Orders.findById(orderId);
        if (!orderListById) {
            return res.status(404).json({ message: "Order doesn't exists", code: 400, success: false, result: [] })
        }
        return res.status(200).json({ code: 200, success: true, result: orderListById })
    }
    catch (error) {
        res.status(500).res.json({ message: 'Server Error', success: false })
    }
})

//Get All Orders (for admin)
router.get("/get/orders", async (req, res) => {
    try {
        const ordersList = await Orders.find();
        return res.status(200).json({ code: 200, status: true, result: ordersList })
    }
    catch (error) {
        res.status(500).res.json({ message: 'Server Error', success: false })
    }
});

//  Cancel Order (user-side)
router.delete("/delete/cancelOrder/:id", async (req, res) => {
    const orderId = res.params.id;
    try {
        const settings = await appSettingsService.getSettings();
        if (settings.allowOrderCancellation === false) {
            return res.status(403).json({ message: 'Order cancellation is currently disabled', success: false, code: 403 });
        }
        const cancelOrder = await Orders.findById(orderId)
        if (!cancelOrder || cancelOrder.length === 0) {
            return res.status(404).json({ message: "Order doesn't exists", success: false, result: [] })
        }
        await Orders.findByIdAndDelete(orderId)
        return res.status(200).json({ message: "Order cancel successfully", code: 200, status: true })
    }
    catch (error) {
        res.status(500).res.json({ message: 'Server Error', success: false })
    }
})

router.put("/update/order/:id", async (req, res) => {
    const { orderStatus } = req.body;
    const { orderId } = req.params.id;
    try {
        const order = await Orders.findById(orderId);
        if (!order) {
            res.status()
        }
    }
    catch (error) {
        res.status(500).res.json({ message: 'Server Error', success: false })
    }
})

module.exports = router;