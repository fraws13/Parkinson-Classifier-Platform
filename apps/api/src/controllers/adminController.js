import { newDoctor, patientTransfer, retrainingPolicy } from '../validators/admin.js';

export function createAdminController(adminService, dashboardService, retrainingService) {
  return {
    async dashboard(req, res) {
      res.json(await dashboardService.snapshot());
    },
    async retrainingStatus(req, res) {
      res.json(await retrainingService.getGovernanceStatus());
    },
    async updateRetrainingPolicy(req, res) {
      const result = await retrainingService.updatePolicy(retrainingPolicy.parse(req.body), req.user.id);
      res.json(result);
    },
    async triggerRetraining(req, res) {
      const result = await retrainingService.triggerManual(req.user.id);
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.status(result.status).json({ job: result.job });
    },
    async listDoctors(req, res) {
      res.json({ doctors: await adminService.listDoctors() });
    },
    async registerDoctor(req, res) {
      const doctor = await adminService.registerDoctor(newDoctor.parse(req.body), req.user.id);
      res.status(201).json({ doctor });
    },
    async deleteDoctor(req, res) {
      const result = await adminService.deleteDoctor(req.params.id, req.user.id);
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.status(result.status || 200).json({ mode: result.mode, message: result.message });
    },
    async listPatients(req, res) {
      res.json({ patients: await adminService.listPatients() });
    },
    async transferPatient(req, res) {
      const result = await adminService.transferPatient(req.params.id, patientTransfer.parse(req.body), req.user.id);
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.json({ message: 'Paziente trasferito. Permessi aggiornati.' });
    },
  };
}
