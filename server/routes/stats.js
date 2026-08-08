const express = require('express');
const router = express.Router();
const statsController = require('../controllers/statsController');
const auth = require('../middleware/auth');

router.use(auth);

router.get('/heatmap', statsController.getHeatmap);
router.get('/summary', statsController.getSummary);
router.post('/plan-tomorrow', statsController.planTomorrow);

module.exports = router;
