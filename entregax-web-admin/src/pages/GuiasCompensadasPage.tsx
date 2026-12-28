// Guías Compensadas (tarea 1282)
// EntregaX absorbe el costo de estas guías; salen del cobro pero se conserva
// el costo para reclamo al proveedor. Marcar/revertir es solo Dirección.
import { useEffect, useState, useCallback } from 'react';
import {
  Box, Paper, Typography, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Chip, Button, TextField, Dialog, DialogTitle, DialogContent, DialogActions,
  CircularProgress, Alert, Stack, Tooltip,
} from '@mui/material';
import VolunteerActivismIcon from '@mui/icons-material/VolunteerActivism';
import UndoIcon from '@mui/icons-material/Undo';
import api from '../services/api';
import { fmtMXN } from '../utils/packageCosts';

interface Compensada {
  id: number;
  tracking_internal: string;
  service_type: string;
  status: string;
  compensada_motivo: string;
  compensada_at: string | null;
  costo_estimado: number;
  cliente: string | null;
  casillero: string | null;
  compensada_por_nombre: string | null;
}

export default function GuiasCompensadasPage() {
  const [rows, setRows] = useState<Compensada[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [costoTotal, setCostoTotal] = useState(0);

  const [markOpen, setMarkOpen] = useState(false);
  const [tracking, setTracking] = useState('');
  const [motivo, setMotivo] = useState('');
  const [saving, setSaving] = useState(false);
  const [formMsg, setFormMsg] = useState<{ sev: 'success' | 'error'; txt: string } | null>(null);

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/admin/packages/compensadas');
      setRows(res.data.compensadas || []);
      setCostoTotal(Number(res.data.costo_absorbido_estimado) || 0);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No se pudieron cargar las guías compensadas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const marcar = async () => {
    if (!tracking.trim() || !motivo.trim()) {
      setFormMsg({ sev: 'error', txt: 'Captura el número de guía y el motivo.' });
      return;
    }
    setSaving(true);
    setFormMsg(null);
    try {
      const res = await api.post('/admin/packages/compensar-por-guia', {
        tracking: tracking.trim(), motivo: motivo.trim(),
      });
      setFormMsg({ sev: 'success', txt: res.data.message || 'Guía compensada.' });
      setTracking('');
      setMotivo('');
      await cargar();
    } catch (e: any) {
      setFormMsg({ sev: 'error', txt: e?.response?.data?.error || 'No se pudo compensar la guía.' });
    } finally {
      setSaving(false);
    }
  };

  const revertir = async (id: number, trk: string) => {
    if (!window.confirm(`¿Revertir la compensación de ${trk}? Volverá al cobro.`)) return;
    try {
      await api.post(`/admin/packages/${id}/descompensar`);
      await cargar();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No se pudo revertir.');
    }
  };

  return (
    <Box sx={{ p: 3 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Stack direction="row" alignItems="center" spacing={1.5}>
          <VolunteerActivismIcon color="primary" />
          <Box>
            <Typography variant="h5" fontWeight={800}>Guías Compensadas</Typography>
            <Typography variant="body2" color="text.secondary">
              Guías que EntregaX absorbe: salen del cobro, pero se conserva su costo para el reclamo al proveedor.
            </Typography>
          </Box>
        </Stack>
        <Button variant="contained" startIcon={<VolunteerActivismIcon />} onClick={() => { setFormMsg(null); setMarkOpen(true); }}>
          Compensar una guía
        </Button>
      </Stack>

      <Stack direction="row" spacing={2} sx={{ mb: 2 }}>
        <Paper sx={{ p: 2, flex: 1 }}>
          <Typography variant="caption" color="text.secondary">Guías compensadas</Typography>
          <Typography variant="h4" fontWeight={800}>{rows.length}</Typography>
        </Paper>
        <Paper sx={{ p: 2, flex: 1 }}>
          <Typography variant="caption" color="text.secondary">Costo absorbido (estimado)</Typography>
          <Typography variant="h4" fontWeight={800}>{fmtMXN(costoTotal)}</Typography>
        </Paper>
      </Stack>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Guía</TableCell>
              <TableCell>Cliente</TableCell>
              <TableCell>Servicio</TableCell>
              <TableCell align="right">Costo absorbido</TableCell>
              <TableCell>Motivo</TableCell>
              <TableCell>Autorizó</TableCell>
              <TableCell>Fecha</TableCell>
              <TableCell align="center">Acción</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={8} align="center"><CircularProgress size={24} sx={{ my: 2 }} /></TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={8} align="center">
                <Typography color="text.secondary" sx={{ py: 2 }}>Sin guías compensadas.</Typography>
              </TableCell></TableRow>
            ) : rows.map((r) => (
              <TableRow key={r.id} hover>
                <TableCell><Typography variant="body2" fontWeight={700}>{r.tracking_internal}</Typography></TableCell>
                <TableCell>
                  <Typography variant="body2">{r.cliente || '—'}</Typography>
                  {r.casillero && <Typography variant="caption" color="text.secondary">{r.casillero}</Typography>}
                </TableCell>
                <TableCell><Chip size="small" label={r.service_type || '—'} /></TableCell>
                <TableCell align="right">{fmtMXN(Number(r.costo_estimado) || 0)}</TableCell>
                <TableCell sx={{ maxWidth: 280 }}>
                  <Tooltip title={r.compensada_motivo || ''}>
                    <Typography variant="body2" noWrap>{r.compensada_motivo || '—'}</Typography>
                  </Tooltip>
                </TableCell>
                <TableCell><Typography variant="body2">{r.compensada_por_nombre || '—'}</Typography></TableCell>
                <TableCell>
                  <Typography variant="body2">
                    {r.compensada_at ? new Date(r.compensada_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                  </Typography>
                </TableCell>
                <TableCell align="center">
                  <Tooltip title="Revertir: vuelve al cobro">
                    <Button size="small" color="warning" startIcon={<UndoIcon />} onClick={() => revertir(r.id, r.tracking_internal)}>
                      Revertir
                    </Button>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={markOpen} onClose={() => setMarkOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Compensar una guía</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            La guía saldrá del cobro al cliente. El costo se conserva para reclamarlo al proveedor. No aplica a guías ya pagadas.
          </Typography>
          {formMsg && <Alert severity={formMsg.sev} sx={{ mb: 2 }}>{formMsg.txt}</Alert>}
          <TextField
            fullWidth label="Número de guía" value={tracking}
            onChange={(e) => setTracking(e.target.value)} sx={{ mb: 2 }} autoFocus
          />
          <TextField
            fullWidth label="Motivo de la compensación" value={motivo}
            onChange={(e) => setMotivo(e.target.value)} multiline minRows={2}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMarkOpen(false)}>Cerrar</Button>
          <Button variant="contained" onClick={marcar} disabled={saving}>
            {saving ? 'Guardando…' : 'Compensar'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
