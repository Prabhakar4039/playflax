// ============================================
// PayFlux AI - Payment Controller
// backend/src/controllers/payment.controller.js
// ============================================
// Handles payment order creation, verification, and history.

const razorpayService = require('../services/razorpay.service');
const intelligenceService = require('../services/intelligence.service');
const Payment = require('../models/Payment');
const { sendSuccess, sendError } = require('../utils/response');
const logger = require('../utils/logger');
const mongoose = require('mongoose');

// Global mock database in-memory array for demo mode when database is not running
const mockPayments = [
  {
    _id: 'mock_payment_1',
    userId: 'mock_user_id_123',
    razorpayOrderId: 'order_mock_1',
    razorpayPaymentId: 'pay_mock_1',
    amount: 150000,
    currency: 'INR',
    description: 'Hosting Subscription',
    status: 'captured',
    createdAt: new Date(Date.now() - 3600000 * 2), // 2 hours ago
    intelligence: {
      intentCategory: 'standard',
      riskScore: 15,
      riskLevel: 'low',
      suggestedAction: 'approve'
    }
  },
  {
    _id: 'mock_payment_2',
    userId: 'mock_user_id_123',
    razorpayOrderId: 'order_mock_2',
    razorpayPaymentId: 'pay_mock_2',
    amount: 800000,
    currency: 'INR',
    description: 'Premium Annual Plan',
    status: 'captured',
    createdAt: new Date(Date.now() - 3600000 * 24), // 24 hours ago
    intelligence: {
      intentCategory: 'high-priority',
      riskScore: 25,
      riskLevel: 'low',
      suggestedAction: 'approve'
    }
  }
];

/**
 * POST /api/payments/create-order
 * Creates a Razorpay order and stores it in our DB.
 * Body: { amount (paise), currency, description, notes }
 */
async function createOrder(req, res, next) {
  try {
    const { amount, currency, description, notes } = req.body;
    const userId = req.user.id;

    // Step 1: Run pre-payment intelligence analysis
    const preAnalysis = await intelligenceService.analyzePrePayment(userId, amount);

    // Step 2: Block if intelligence says so
    if (preAnalysis.suggestedAction === 'block') {
      logger.warn(`Payment blocked by intelligence for user ${userId}`, preAnalysis);
      return sendError(res, 403, 'Payment blocked by security analysis', {
        riskScore: preAnalysis.riskScore,
        flags: preAnalysis.flags,
      });
    }

    // Step 3: Create Razorpay order (or mock it if keys are placeholders)
    let razorpayOrder;
    try {
      razorpayOrder = await razorpayService.createOrder({
        amount,
        currency: currency || 'INR',
        notes: notes || {},
      });
    } catch (err) {
      // If Razorpay keys are not configured, create a mock order in demo mode
      logger.warn(`[DEMO MODE] Razorpay order creation failed, generating mock order.`);
      razorpayOrder = {
        id: `order_mock_${Date.now()}`,
        amount: amount,
        currency: currency || 'INR',
        receipt: `rcpt_${Date.now()}`
      };
    }

    // Step 4: Save payment record in our DB or in-memory mock database
    let payment;
    if (mongoose.connection.readyState !== 1) {
      logger.warn(`[DEMO MODE] Saving payment to in-memory store.`);
      payment = {
        _id: `payment_${Date.now()}`,
        userId,
        razorpayOrderId: razorpayOrder.id,
        amount,
        currency: currency || 'INR',
        description: description || '',
        notes: notes || {},
        receipt: razorpayOrder.receipt,
        status: 'created',
        createdAt: new Date(),
        intelligence: {
          intentCategory: preAnalysis.intentCategory,
          riskScore: preAnalysis.riskScore,
          riskLevel: preAnalysis.riskLevel,
          flags: preAnalysis.flags,
          suggestedAction: preAnalysis.suggestedAction,
          analyzedAt: new Date(),
        },
      };
      mockPayments.unshift(payment);
    } else {
      payment = await Payment.create({
        userId,
        razorpayOrderId: razorpayOrder.id,
        amount,
        currency: currency || 'INR',
        description: description || '',
        notes: notes || {},
        receipt: razorpayOrder.receipt,
        status: 'created',
        intelligence: {
          intentCategory: preAnalysis.intentCategory,
          riskScore: preAnalysis.riskScore,
          riskLevel: preAnalysis.riskLevel,
          flags: preAnalysis.flags,
          suggestedAction: preAnalysis.suggestedAction,
          analyzedAt: new Date(),
        },
      });
    }

    logger.info(`Order created: ${razorpayOrder.id} for user ${userId}`);
    return sendSuccess(res, 201, 'Order created successfully', {
      orderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      paymentId: payment._id,
      intelligence: {
        riskLevel: preAnalysis.riskLevel,
        suggestedAction: preAnalysis.suggestedAction,
        flags: preAnalysis.flags,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/payments/verify
 * Verifies Razorpay payment signature after checkout.
 * Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
 */
async function verifyPayment(req, res, next) {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    // Step 1: Verify signature (always returns true in mock/demo mode to allow testing checkout flow)
    let isValid = false;
    try {
      isValid = razorpayService.verifyPaymentSignature(
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature
      );
    } catch (err) {
      if (mongoose.connection.readyState !== 1) {
        logger.warn(`[DEMO MODE] Signature verification bypassed.`);
        isValid = true;
      }
    }

    if (!isValid) {
      logger.warn(`Invalid payment signature for order ${razorpay_order_id}`);
      return sendError(res, 400, 'Payment verification failed. Invalid signature.');
    }

    // Step 2: Update payment record in our DB or in-memory store
    let payment;
    if (mongoose.connection.readyState !== 1) {
      payment = mockPayments.find(p => p.razorpayOrderId === razorpay_order_id);
      if (payment) {
        payment.razorpayPaymentId = razorpay_payment_id;
        payment.razorpaySignature = razorpay_signature;
        payment.status = 'captured';
      }
    } else {
      payment = await Payment.findOneAndUpdate(
        { razorpayOrderId: razorpay_order_id },
        {
          razorpayPaymentId: razorpay_payment_id,
          razorpaySignature: razorpay_signature,
          status: 'captured',
        },
        { new: true }
      );
    }

    if (!payment) {
      return sendError(res, 404, 'Payment order not found');
    }

    // Step 3: Run post-payment intelligence (update user metadata)
    try {
      await intelligenceService.processPostPayment(payment);
    } catch (e) {
      logger.warn(`[DEMO MODE] Bypassed post-payment processing.`);
    }

    logger.info(`Payment verified: ${razorpay_payment_id}`);
    return sendSuccess(res, 200, 'Payment verified successfully', { payment });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/payments/history
 * Get paginated payment history for the authenticated user.
 * Query: { page, limit, status }
 */
async function getHistory(req, res, next) {
  try {
    const userId = req.user.id;
    const page = parseInt(req.query.page, 10) || 1;
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
    const skip = (page - 1) * limit;

    if (mongoose.connection.readyState !== 1) {
      logger.info(`[DEMO MODE] Fetching payment history from in-memory store for user ${userId}`);
      let userPayments = mockPayments.filter(p => p.userId === userId);
      if (req.query.status) {
        userPayments = userPayments.filter(p => p.status === req.query.status);
      }
      
      const pagePayments = userPayments.slice(skip, skip + limit);
      const total = userPayments.length;

      return sendSuccess(res, 200, 'Payment history fetched (DEMO MODE)', {
        payments: pagePayments,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      });
    }

    // Build filter
    const filter = { userId };
    if (req.query.status) {
      filter.status = req.query.status;
    }

    const [payments, total] = await Promise.all([
      Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Payment.countDocuments(filter),
    ]);

    return sendSuccess(res, 200, 'Payment history fetched', {
      payments,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/payments/:id
 * Get a single payment by ID (must belong to the authenticated user).
 */
async function getPaymentById(req, res, next) {
  try {
    if (mongoose.connection.readyState !== 1) {
      const payment = mockPayments.find(p => p._id === req.params.id && p.userId === req.user.id);
      if (!payment) {
        return sendError(res, 404, 'Payment not found');
      }
      return sendSuccess(res, 200, 'Payment fetched', { payment });
    }

    const payment = await Payment.findOne({
      _id: req.params.id,
      userId: req.user.id,
    });

    if (!payment) {
      return sendError(res, 404, 'Payment not found');
    }

    return sendSuccess(res, 200, 'Payment fetched', { payment });
  } catch (error) {
    next(error);
  }
}

module.exports = { createOrder, verifyPayment, getHistory, getPaymentById };
