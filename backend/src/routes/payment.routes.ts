import { Router } from 'express';
import { paymentController } from '../controllers/payment.controller';

const router = Router();

router.post('/webhook', paymentController.handleWebhook.bind(paymentController));

export default router;
