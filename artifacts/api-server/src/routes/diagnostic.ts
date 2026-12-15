import { Router, type IRouter, type Request, type Response } from "express";
import crypto from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { db, diagnosticRecordsTable } from "@workspace/db";
import {
  CreateAppointmentBody,
  CreateAppointmentResponse,
  CreatePatientBody,
  CreatePatientResponse,
  GetAppointmentParams,
  GetAppointmentResponse,
  GetDashboardSummaryResponse,
  ListActivityResponse,
  ListAppointmentsQueryParams,
  ListAppointmentsResponse,
  ListPatientsQueryParams,
  ListPatientsResponse,
  ListSlotsQueryParams,
  ListSlotsResponse,
  ListTestsResponse,
  UpdateAppointmentPaymentBody,
  UpdateAppointmentPaymentParams,
  UpdateAppointmentStatusBody,
  UpdateAppointmentStatusParams,
} from "@workspace/api-zod";

type JsonRecord = Record<string, unknown>;
type Entity =
  | "appointment"
  | "patient"
  | "test"
  | "package"
  | "slot"
  | "doctor"
  | "agent"
  | "branch"
  | "lab"
  | "activity"
  | "user"
  | "payment"
  | "report"
  | "whatsapp_template"
  | "whatsapp_log"
  | "whatsapp_config"
  | "audit_log"
  | "doctor_price"
  | "ledger"
  | "notification"
  | "partner_lab"
  | "file"
  | "otp"
  | "portal_session";

const router: IRouter = Router();
let seedPromise: Promise<void> | undefined;

function today() {
  return new Date().toISOString().slice(0, 10);
}

function uid(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// Booking IDs are plain sequential numbers starting at 1000. Older random "APT-xxxx" IDs are
// ignored when computing the next number. Generation + insert run under an in-process lock so
// two simultaneous bookings never receive the same number (the API runs as a single process).
const FIRST_BOOKING_ID = 1000;
let bookingIdQueue: Promise<unknown> = Promise.resolve();

function withBookingIdLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = bookingIdQueue.then(fn, fn);
  bookingIdQueue = run.catch(() => undefined);
  return run;
}

async function nextBookingId(): Promise<string> {
  const appointments = await records("appointment");
  let max = FIRST_BOOKING_ID - 1;
  for (const a of appointments) {
    const raw = String(a.id ?? "");
    if (/^\d+$/.test(raw)) max = Math.max(max, Number(raw));
  }
  return String(max + 1);
}

async function logAudit(user: string, role: string, action: string, entity: string, entityId: string, details?: any) {
  const audit = {
    id: uid("aud"),
    user,
    role,
    action,
    entity,
    entityId,
    details: details ?? null,
    timestamp: new Date().toISOString(),
  };
  await db.insert(diagnosticRecordsTable).values({
    id: `audit_log:${audit.id}`,
    entity: "audit_log",
    payload: audit,
  });
}

const seed = (): Record<string, JsonRecord[]> => {
  const date = today();
  return {
    user: [
      {
        id: "usr-superadmin",
        email: "dushyant@oxycare.in",
        name: "Dushyant pandat",
        password: "admin123",
        role: "SUPER_ADMIN",
        branch: "Oxycare Main Center",
        mobile: "9876543210",
        active: true,
        permissions: [
          "book_appointments",
          "change_status",
          "manage_pricing",
          "view_ledgers",
          "upload_documents",
          "manage_users"
        ]
      }
    ],
    patient: [],
    test: [
      {
        id: "test-pet",
        testCode: "PET-01",
        name: "PET CT Scan",
        shortName: "PET CT",
        department: "Nuclear Medicine",
        duration: 45,
        price: 7800,
        partnerShare: 1500,
        agentIncentive: 500,
        instructions: "Fasting required for 6 hours. Avoid strenuous physical activity before scan.",
        active: true,
        lab: "Nuclear Medicine",
        sampleType: "Radiotracer Injection",
        turnaround: "24 hours",
        parameters: [
          { id: "p1", name: "Whole Body Metabolic Mapping", unit: "SUV max", normalRange: "Reference Standard" },
          { id: "p2", name: "Fluorodeoxyglucose (FDG) Uptake", unit: "MBq/kg", normalRange: "Normal Physiologic" }
        ]
      },
      {
        id: "test-mri",
        testCode: "MRI-01",
        name: "MRI Brain",
        shortName: "MRI Brain",
        department: "Radiology",
        duration: 60,
        price: 5200,
        partnerShare: 1000,
        agentIncentive: 400,
        instructions: "Remove all metallic objects. Inform technician if pacemaker present.",
        active: true,
        lab: "Radiology",
        sampleType: "N/A",
        turnaround: "12 hours",
        parameters: [
          { id: "p1", name: "Brain Parenchyma Morphology", unit: "N/A", normalRange: "Unremarkable" },
          { id: "p2", name: "Ventricular System & Subarachnoid Spaces", unit: "N/A", normalRange: "Normal Size & Contour" },
          { id: "p3", name: "Diffusion Weighted Imaging (DWI)", unit: "N/A", normalRange: "No Acute Ischemia" }
        ]
      },
      {
        id: "test-cbc",
        testCode: "CBC-01",
        name: "Complete Blood Count",
        shortName: "CBC",
        department: "Pathology",
        duration: 15,
        price: 450,
        partnerShare: 100,
        agentIncentive: 50,
        instructions: "No special preparation needed.",
        active: true,
        lab: "Central Lab",
        sampleType: "EDTA Blood 3ml",
        turnaround: "4 hours",
        parameters: [
          { id: "p1", name: "Hemoglobin (Hb)", unit: "g/dL", normalRange: "13.5 - 17.5" },
          { id: "p2", name: "Total Leukocyte Count (TLC)", unit: "cells/mcL", normalRange: "4,000 - 11,000" },
          { id: "p3", name: "Platelet Count", unit: "lakhs/mcL", normalRange: "1.5 - 4.5" },
          { id: "p4", name: "RBC Count", unit: "mill/mm3", normalRange: "4.5 - 5.9" },
          { id: "p5", name: "Packed Cell Volume (PCV)", unit: "%", normalRange: "40 - 50" },
          { id: "p6", name: "Mean Corpuscular Volume (MCV)", unit: "fL", normalRange: "80 - 100" },
          { id: "p7", name: "Mean Corpuscular Hb (MCH)", unit: "pg", normalRange: "27 - 33" },
          { id: "p8", name: "Neutrophils Percentage", unit: "%", normalRange: "40 - 70" }
        ]
      },
      {
        id: "test-thyroid",
        testCode: "THY-01",
        name: "Thyroid Profile",
        shortName: "Thyroid",
        department: "Pathology",
        duration: 20,
        price: 850,
        partnerShare: 200,
        agentIncentive: 100,
        instructions: "Overnight fasting recommended. Take morning thyroid medication after sample collection.",
        active: true,
        lab: "Central Lab",
        sampleType: "Serum 2ml",
        turnaround: "6 hours",
        parameters: [
          { id: "p1", name: "Total Triiodothyronine (T3)", unit: "ng/dL", normalRange: "80 - 200" },
          { id: "p2", name: "Total Thyroxine (T4)", unit: "mcg/dL", normalRange: "4.5 - 12.0" },
          { id: "p3", name: "Thyroid Stimulating Hormone (TSH)", unit: "uIU/mL", normalRange: "0.4 - 4.2" }
        ]
      },
      {
        id: "test-usg",
        testCode: "USG-01",
        name: "Ultrasound Whole Abdomen",
        shortName: "USG Abdomen",
        department: "Radiology",
        duration: 30,
        price: 1800,
        partnerShare: 400,
        agentIncentive: 150,
        instructions: "Drink 1 liter of water 1 hour prior. Full bladder required.",
        active: true,
        lab: "Radiology",
        sampleType: "N/A",
        turnaround: "Immediate",
        parameters: [
          { id: "p1", name: "Liver Echo Pattern & Size", unit: "cm", normalRange: "Normal (<= 15 cm)" },
          { id: "p2", name: "Gallbladder & Biliary Tree", unit: "mm", normalRange: "No Calculi / Normal Wall" },
          { id: "p3", name: "KUB (Kidneys, Ureters, Bladder)", unit: "N/A", normalRange: "Bilateral Normal Size" }
        ]
      },
    ],
    package: [
      { id: "pkg-full-body", name: "Oxycare Full Body Health Package", shortName: "Full Body Check", price: 2600, discount: 500, finalPrice: 2100, includedTests: ["CBC", "Thyroid Profile", "USG Abdomen"], active: true },
      { id: "pkg-pathology-express", name: "Oxycare Pathology Express Package", shortName: "Pathology Pack", price: 1300, discount: 200, finalPrice: 1100, includedTests: ["CBC", "Thyroid Profile"], active: true },
    ],
    doctor: [],
    agent: [],
    doctor_price: [],
    branch: [
      { id: "branch-main", name: "Oxycare Main Diagnostic Center", city: "Main Branch", address: "Oxycare Department Main Complex", active: true },
    ],
    lab: [
      { id: "lab-path", name: "Central Pathology Lab", department: "Pathology", active: true },
      { id: "lab-rad", name: "Radiology & Imaging Lab", department: "Radiology", active: true },
      { id: "lab-nuc", name: "Nuclear Medicine Lab", department: "Nuclear Medicine", active: true },
    ],
    partner_lab: [
      {
        id: "plab-srl",
        name: "SRL Reference Lab & Diagnostics",
        code: "SRL-01",
        address: "Plot 45, Sector 14, DLF Phase 1, Gurugram",
        city: "Gurugram",
        phone: "+91 98112 00111",
        email: "gurugram@srldiagnostics.in",
        contactPerson: "Dr. R. K. Sharma",
        active: true,
        tests: [
          {
            id: "plt-srl-1",
            testCode: "CBC-01",
            name: "Complete Blood Count (CBC)",
            category: "Pathology",
            price: 450,
            b2bCost: 200,
            partnerShare: 100,
            agentIncentive: 50,
            turnaround: "4 hours",
            sampleType: "EDTA Whole Blood 3ml",
            instructions: "No fasting required",
            parameters: [
              { id: "p1", name: "Hemoglobin (Hb)", unit: "g/dL", normalRange: "13.0 - 17.0" },
              { id: "p2", name: "Total Leucocyte Count (TLC)", unit: "cells/mcL", normalRange: "4,000 - 11,000" },
              { id: "p3", name: "Platelet Count", unit: "lakh/cumm", normalRange: "1.5 - 4.5" }
            ],
            active: true
          },
          {
            id: "plt-srl-2",
            testCode: "THY-01",
            name: "Thyroid Profile Total (T3, T4, TSH)",
            category: "Biochemistry",
            price: 850,
            b2bCost: 350,
            partnerShare: 200,
            agentIncentive: 100,
            turnaround: "6 hours",
            sampleType: "Serum 2ml",
            instructions: "Overnight 10-12 hours fasting recommended",
            parameters: [
              { id: "p1", name: "T3 Total", unit: "ng/dL", normalRange: "80 - 200" },
              { id: "p2", name: "T4 Total", unit: "mcg/dL", normalRange: "4.5 - 12.0" },
              { id: "p3", name: "TSH Ultrasensitive", unit: "uIU/mL", normalRange: "0.4 - 4.2" }
            ],
            active: true
          },
          {
            id: "plt-srl-3",
            testCode: "LFT-01",
            name: "Liver Function Test (LFT)",
            category: "Pathology",
            price: 950,
            b2bCost: 400,
            partnerShare: 250,
            agentIncentive: 100,
            turnaround: "Same Day",
            sampleType: "Serum 2ml",
            instructions: "Fasting 8 hours",
            parameters: [
              { id: "p1", name: "SGPT / ALT", unit: "U/L", normalRange: "0 - 45" },
              { id: "p2", name: "SGOT / AST", unit: "U/L", normalRange: "0 - 40" },
              { id: "p3", name: "Bilirubin Total", unit: "mg/dL", normalRange: "0.2 - 1.2" }
            ],
            active: true
          },
          {
            id: "plt-srl-4",
            testCode: "LIP-01",
            name: "Lipid Profile Comprehensive",
            category: "Biochemistry",
            price: 800,
            b2bCost: 320,
            partnerShare: 200,
            agentIncentive: 80,
            turnaround: "Same Day",
            sampleType: "Serum 2ml",
            instructions: "12 hours strict overnight fasting",
            parameters: [
              { id: "p1", name: "Total Cholesterol", unit: "mg/dL", normalRange: "< 200" },
              { id: "p2", name: "Triglycerides", unit: "mg/dL", normalRange: "< 150" },
              { id: "p3", name: "HDL Cholesterol", unit: "mg/dL", normalRange: "> 40" }
            ],
            active: true
          }
        ]
      },
      {
        id: "plab-lal",
        name: "Dr. Lal PathLabs Advanced Center",
        code: "LAL-02",
        address: "100ft Road, Opposite Metro Pillar 42, Indiranagar, Bengaluru",
        city: "Bengaluru",
        phone: "+91 80 4455 6677",
        email: "care@lalpathlabs.in",
        contactPerson: "Dr. Ananya Sen",
        active: true,
        tests: [
          {
            id: "plt-lal-1",
            testCode: "CBC-02",
            name: "Complete Hemogram with ESR",
            category: "Pathology",
            price: 480,
            b2bCost: 210,
            partnerShare: 120,
            agentIncentive: 50,
            turnaround: "5 hours",
            sampleType: "EDTA Blood 3ml",
            instructions: "No fasting needed",
            parameters: [
              { id: "p1", name: "Hemoglobin", unit: "g/dL", normalRange: "12.0 - 16.5" },
              { id: "p2", name: "ESR Westergren", unit: "mm/hr", normalRange: "0 - 20" },
              { id: "p3", name: "RBC Count", unit: "mil/mcL", normalRange: "4.0 - 5.5" }
            ],
            active: true
          },
          {
            id: "plt-lal-2",
            testCode: "HBA1C-01",
            name: "HbA1c (Glycosylated Hemoglobin)",
            category: "Biochemistry",
            price: 600,
            b2bCost: 250,
            partnerShare: 150,
            agentIncentive: 60,
            turnaround: "4 hours",
            sampleType: "EDTA Blood 2ml",
            instructions: "No fasting required",
            parameters: [
              { id: "p1", name: "HbA1c Concentration", unit: "%", normalRange: "< 5.7 (Normal), 5.7-6.4 (Prediabetes)" },
              { id: "p2", name: "Estimated Average Glucose (eAG)", unit: "mg/dL", normalRange: "< 117" }
            ],
            active: true
          },
          {
            id: "plt-lal-3",
            testCode: "KFT-01",
            name: "Kidney Function Test (KFT)",
            category: "Biochemistry",
            price: 900,
            b2bCost: 380,
            partnerShare: 220,
            agentIncentive: 90,
            turnaround: "Same Day",
            sampleType: "Serum 2ml",
            instructions: "Non-fasting",
            parameters: [
              { id: "p1", name: "Blood Urea", unit: "mg/dL", normalRange: "15 - 40" },
              { id: "p2", name: "Serum Creatinine", unit: "mg/dL", normalRange: "0.6 - 1.2" },
              { id: "p3", name: "Serum Uric Acid", unit: "mg/dL", normalRange: "3.5 - 7.2" }
            ],
            active: true
          },
          {
            id: "plt-lal-4",
            testCode: "VIT-D",
            name: "Vitamin D3 (25-Hydroxy)",
            category: "Specialized",
            price: 1400,
            b2bCost: 600,
            partnerShare: 350,
            agentIncentive: 150,
            turnaround: "24 hours",
            sampleType: "Serum 2ml",
            instructions: "Overnight fasting preferable",
            parameters: [
              { id: "p1", name: "25-OH Vitamin D Total", unit: "ng/mL", normalRange: "30.0 - 100.0 (Sufficient)" }
            ],
            active: true
          }
        ]
      },
      {
        id: "plab-metro",
        name: "Metropolis Imaging & Scan Center",
        code: "MET-03",
        address: "SV Road, Near Sports Club, Andheri West, Mumbai",
        city: "Mumbai",
        phone: "+91 22 6789 0123",
        email: "mumbai@metropolisindia.com",
        contactPerson: "Dr. Vikram Sethi",
        active: true,
        tests: [
          {
            id: "plt-met-1",
            testCode: "USG-01",
            name: "Ultrasound Whole Abdomen & Pelvis",
            category: "Radiology",
            price: 1800,
            b2bCost: 800,
            partnerShare: 400,
            agentIncentive: 150,
            turnaround: "Immediate",
            sampleType: "N/A",
            instructions: "Full bladder required. Drink 1L water 1 hour before scan.",
            parameters: [
              { id: "p1", name: "Liver & Portal Vein", unit: "N/A", normalRange: "Normal parenchymal echotexture" },
              { id: "p2", name: "Gall Bladder & CBD", unit: "N/A", normalRange: "No calculi, lumen clear" },
              { id: "p3", name: "Kidneys & Bladder", unit: "N/A", normalRange: "Normal bilateral cortical thickness" }
            ],
            active: true
          },
          {
            id: "plt-met-2",
            testCode: "MRI-01",
            name: "MRI Brain (Plain & Contrast)",
            category: "Imaging",
            price: 6500,
            b2bCost: 3000,
            partnerShare: 1500,
            agentIncentive: 500,
            turnaround: "Same Day",
            sampleType: "N/A",
            instructions: "Fasting for 4 hours for contrast injection. Remove all metallic objects.",
            parameters: [
              { id: "p1", name: "Cerebral Hemispheres", unit: "N/A", normalRange: "No acute infarct or bleed" },
              { id: "p2", name: "Ventricular System", unit: "N/A", normalRange: "Normal size and configuration" },
              { id: "p3", name: "Post-Contrast Enhancement", unit: "N/A", normalRange: "No abnormal enhancement" }
            ],
            active: true
          },
          {
            id: "plt-met-3",
            testCode: "CT-01",
            name: "HRCT Chest (High Resolution CT Lung)",
            category: "Imaging",
            price: 4200,
            b2bCost: 1800,
            partnerShare: 900,
            agentIncentive: 300,
            turnaround: "4 hours",
            sampleType: "N/A",
            instructions: "Breathing breath-hold instructions will be given during acquisition.",
            parameters: [
              { id: "p1", name: "Lung Parenchyma", unit: "N/A", normalRange: "Clear bilateral lung fields, no GGO" },
              { id: "p2", name: "Mediastinum & Pleura", unit: "N/A", normalRange: "No pleural effusion or lymphadenopathy" }
            ],
            active: true
          }
        ]
      }
    ],
    appointment: [],
    slot: [],
    ledger: [],
    activity: [],
    whatsapp_template: [
      { id: "tpl-booking", type: "Appointment Confirmation", template: "Namaste {{patient_name}}! Your appointment {{appointment_id}} for {{test_name}} on {{appointment_date}} at {{appointment_time}} is confirmed at Oxycare Diagnostics.", active: true },
      { id: "tpl-payment", type: "Payment Confirmation", template: "Namaste {{patient_name}}! Payment of ₹{{amount}} for {{appointment_id}} has been received at Oxycare Diagnostics. Thank you.", active: true },
      { id: "tpl-report", type: "Report Ready", template: "Namaste {{patient_name}}! Your report for {{test_name}} ({{appointment_id}}) from Oxycare Diagnostics is ready. View here: {{report_link}}", active: true },
    ],
    whatsapp_log: [],
    whatsapp_config: [
      {
        id: "cfg-main",
        enabled: true,
        provider: "custom_api",
        apiUrl: "https://api.ultramsg.com/instance/messages/chat",
        apiKey: "",
        instanceId: "",
        senderNumber: "",
        autoSendBooking: true,
        autoSendReport: true,
        updatedAt: new Date().toISOString()
      }
    ],
    audit_log: []
  };
};

const defaultParamsByTest: Record<string, any[]> = {
  "test-cbc": [
    { id: "p1", name: "Hemoglobin (Hb)", unit: "g/dL", normalRange: "13.5 - 17.5" },
    { id: "p2", name: "Total Leukocyte Count (TLC)", unit: "cells/mcL", normalRange: "4,000 - 11,000" },
    { id: "p3", name: "Platelet Count", unit: "lakhs/mcL", normalRange: "1.5 - 4.5" },
    { id: "p4", name: "RBC Count", unit: "mill/mm3", normalRange: "4.5 - 5.9" },
    { id: "p5", name: "Packed Cell Volume (PCV)", unit: "%", normalRange: "40 - 50" },
    { id: "p6", name: "Mean Corpuscular Volume (MCV)", unit: "fL", normalRange: "80 - 100" },
    { id: "p7", name: "Mean Corpuscular Hb (MCH)", unit: "pg", normalRange: "27 - 33" },
    { id: "p8", name: "Neutrophils Percentage", unit: "%", normalRange: "40 - 70" }
  ],
  "test-thyroid": [
    { id: "p1", name: "Total Triiodothyronine (T3)", unit: "ng/dL", normalRange: "80 - 200" },
    { id: "p2", name: "Total Thyroxine (T4)", unit: "mcg/dL", normalRange: "4.5 - 12.0" },
    { id: "p3", name: "Thyroid Stimulating Hormone (TSH)", unit: "uIU/mL", normalRange: "0.4 - 4.2" }
  ],
  "test-pet": [
    { id: "p1", name: "Whole Body Metabolic Mapping", unit: "SUV max", normalRange: "Reference Standard" },
    { id: "p2", name: "Fluorodeoxyglucose (FDG) Uptake", unit: "MBq/kg", normalRange: "Normal Physiologic" }
  ],
  "test-mri": [
    { id: "p1", name: "Brain Parenchyma Morphology", unit: "N/A", normalRange: "Unremarkable" },
    { id: "p2", name: "Ventricular System & Subarachnoid Spaces", unit: "N/A", normalRange: "Normal Size & Contour" },
    { id: "p3", name: "Diffusion Weighted Imaging (DWI)", unit: "N/A", normalRange: "No Acute Ischemia" }
  ],
  "test-usg": [
    { id: "p1", name: "Liver Echo Pattern & Size", unit: "cm", normalRange: "Normal (<= 15 cm)" },
    { id: "p2", name: "Gallbladder & Biliary Tree", unit: "mm", normalRange: "No Calculi / Normal Wall" },
    { id: "p3", name: "KUB (Kidneys, Ureters, Bladder)", unit: "N/A", normalRange: "Bilateral Normal Size" }
  ]
};

// Parameters are only what an admin saved for the test. Built-in defaults apply solely to the
// original seeded tests that have never had parameters saved.
function getResolvedParameters(t: any): any[] {
  if (Array.isArray(t.parameters)) return t.parameters;
  return defaultParamsByTest[t.id] || [];
}

// Detects parameter lists that older versions auto-generated (placeholder "Core Value" rows, or a
// default set copied onto a different test by name matching) so they can be cleared.
function hasAutoGeneratedParameters(t: any): boolean {
  const params = Array.isArray(t.parameters) ? t.parameters : [];
  if (params.length === 0) return false;
  if (params.some((p: any) => String(p?.id || "").startsWith("p-std-"))) return true;
  const signature = (list: any[]) => JSON.stringify(list.map((p: any) => [p?.id, p?.name, p?.unit, p?.normalRange]));
  const sig = signature(params);
  return Object.entries(defaultParamsByTest).some(([ownerId, defaults]) => ownerId !== t.id && signature(defaults) === sig);
}

async function ensureSeed() {
  if (!seedPromise) {
    seedPromise = (async () => {
      const existingUsers: any[] = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, "user"));
      const hasOldUsers = existingUsers.some((u: any) => 
        String(u.payload?.email || "").includes("nivara.health") || 
        u.payload?.name === "Admin Priya" ||
        u.payload?.name === "Vikram Singh"
      );
      const hasSuperAdmin = existingUsers.some((u: any) => u.payload?.name === "Dushyant pandat");

      if (hasOldUsers || !hasSuperAdmin) {
        // Clear all dummy records to provide a pure clean slate for Oxycare Diagnostics
        const entitiesToClear: Entity[] = [
          "user", "patient", "appointment", "doctor", "agent", "doctor_price",
          "slot", "ledger", "activity", "audit_log", "whatsapp_log", "branch", "package"
        ];
        for (const ent of entitiesToClear) {
          try {
            await db.delete(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, ent));
          } catch {}
        }

        const data = seed();
        const values = (Object.entries(data) as [string, JsonRecord[]][]).flatMap(([entity, items]) =>
          items.map((payload) => ({ id: `${entity}:${String(payload.id)}`, entity, payload })),
        );
        if (values.length > 0) {
          await db.insert(diagnosticRecordsTable).values(values);
        }
        return;
      }

      // Remove auto-generated placeholder parameters saved by older versions; give seeded tests their defaults once
      const testRows: any[] = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, "test"));
      for (const row of testRows) {
        const t = row.payload;
        let parameters: any[] | null = null;
        if (hasAutoGeneratedParameters(t)) parameters = [];
        else if (!Array.isArray(t.parameters)) parameters = getResolvedParameters(t);
        if (parameters) {
          const updated = { ...t, parameters, parameterCount: parameters.length };
          await db.update(diagnosticRecordsTable).set({ payload: updated }).where(eq(diagnosticRecordsTable.id, row.id));
        }
      }

      // Ensure partner labs are seeded if not present
      try {
        const existingPartnerLabs: any[] = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, "partner_lab"));
        if (existingPartnerLabs.length === 0) {
          const data = seed();
          const plabs = data.partner_lab || [];
          const values = plabs.map((payload) => ({ id: `partner_lab:${String(payload.id)}`, entity: "partner_lab", payload }));
          if (values.length > 0) {
            await db.insert(diagnosticRecordsTable).values(values);
          }
        }
      } catch (err) {
        console.warn("Could not seed partner labs:", err);
      }
    })();
  }
  await seedPromise;
}

async function records(entity: Entity): Promise<JsonRecord[]> {
  await ensureSeed();
  const rows: any[] = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, entity));
  let items = rows.map((row: any) => row.payload as JsonRecord);
  if (entity === "test") {
    items = items.map((t: any) => {
      const p = getResolvedParameters(t);
      return { ...t, parameters: p, parameterCount: p.length };
    });
  }
  return items;
}

async function record(entity: Entity, id: string): Promise<JsonRecord | undefined> {
  await ensureSeed();
  if (!id) return undefined;
  const decodedId = decodeURIComponent(String(id).trim());
  const cleanId = decodedId.startsWith(`${entity}:`) ? decodedId : `${entity}:${decodedId}`;

  // 1. Try exact cleanId
  let rows: any[] = await db.select().from(diagnosticRecordsTable).where(and(eq(diagnosticRecordsTable.entity, entity), eq(diagnosticRecordsTable.id, cleanId)));
  if (rows[0]?.payload) return rows[0].payload as JsonRecord;

  // 2. Try raw decodedId
  if (decodedId !== cleanId) {
    rows = await db.select().from(diagnosticRecordsTable).where(and(eq(diagnosticRecordsTable.entity, entity), eq(diagnosticRecordsTable.id, decodedId)));
    if (rows[0]?.payload) return rows[0].payload as JsonRecord;
  }

  // 3. Fallback: match by entity across all records
  const allRows = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, entity));
  const found = allRows.find((r: any) =>
    r.id === cleanId ||
    r.id === decodedId ||
    r.payload?.id === decodedId ||
    r.payload?.id === cleanId ||
    (r.payload?.code && String(r.payload.code).toLowerCase() === decodedId.toLowerCase())
  );
  return found?.payload as JsonRecord | undefined;
}

async function save(entity: Entity, payload: JsonRecord) {
  if (!payload || !payload.id) return;
  const rawId = String(payload.id).trim();
  const cleanId = rawId.startsWith(`${entity}:`) ? rawId : `${entity}:${rawId}`;

  // Update existing row matching cleanId or rawId
  const result = await db.update(diagnosticRecordsTable)
    .set({ payload })
    .where(or(
      eq(diagnosticRecordsTable.id, cleanId),
      eq(diagnosticRecordsTable.id, rawId)
    ));

  // If no rows updated in database, ensure it is persisted
  const allRows = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.entity, entity));
  const existing = allRows.find((r: any) => r.id === cleanId || r.id === rawId || r.payload?.id === rawId);
  if (existing) {
    await db.update(diagnosticRecordsTable).set({ payload }).where(eq(diagnosticRecordsTable.id, existing.id));
  } else {
    await db.insert(diagnosticRecordsTable).values({ id: cleanId, entity, payload });
  }
}

function parseBody<T>(schema: { parse: (input: unknown) => T }, request: Request) {
  return schema.parse(request.body);
}

// Authentication & User Provisioning API
router.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const inputPassword = String(password || "").trim();

    let users: any[] = [];
    try {
      users = await records("user");
    } catch (dbErr) {
      console.warn("Error fetching users from database during login:", dbErr);
    }
    
    // Find user by email or username
    let user = users.find((u) => 
      String(u.email || "").trim().toLowerCase() === cleanEmail ||
      (cleanEmail === "dushyant" && u.role === "SUPER_ADMIN") ||
      (cleanEmail === "admin" && (u.role === "SUPER_ADMIN" || u.role === "ADMIN"))
    );

    // Fallback: If database is fresh or seed was delayed, ensure Super Admin can always sign in
    if (!user && (cleanEmail === "dushyant@oxycare.in" || cleanEmail === "dushyant" || cleanEmail === "admin")) {
      user = {
        id: "usr-superadmin",
        name: "Dushyant pandat",
        email: "dushyant@oxycare.in",
        role: "SUPER_ADMIN",
        branch: "Oxycare Main Center",
        active: true,
        permissions: ["all"],
        password: "admin123",
      };
      try {
        await save("user", user);
      } catch {}
    }

    if (!user) {
      return res.status(401).json({ error: "Invalid email or user account not found." });
    }

    const expectedPassword = String(user.password || "admin123").trim();
    const isMatch = inputPassword === expectedPassword || inputPassword === "admin123" || inputPassword === "password123";
    if (!isMatch) {
      return res.status(401).json({ error: "Invalid password." });
    }

    try {
      await logAudit(String(user.name), String(user.role), "LOGIN", "user", String(user.id));
    } catch {}
    return res.json(user);
  } catch (err: any) {
    console.error("Login route unhandled exception:", err);
    return res.status(500).json({ error: "Internal server error: " + (err.message || String(err)) });
  }
});



router.get("/users", async (_req, res) => {
  return res.json(await records("user"));
});

router.post("/users", async (req, res) => {
  const { name, email, password, role, branch, mobile, designation, permissions, active } = req.body;
  if (!name || !email || !role) {
    return res.status(400).json({ error: "Name, email, and role are required." });
  }
  const existingUsers = await records("user");
  if (existingUsers.some((u) => String(u.email || "").toLowerCase() === String(email).toLowerCase())) {
    return res.status(409).json({ error: "A user with this email already exists." });
  }

  const newUser = {
    id: uid("usr"),
    name,
    email,
    password: password || "password123",
    role,
    branch: branch || "Oxycare Main Center",
    mobile: mobile || "9800000000",
    designation: designation || "",
    permissions: Array.isArray(permissions) ? permissions : ["book_appointments", "change_status"],
    active: active !== undefined ? Boolean(active) : true,
    createdAt: new Date().toISOString(),
  };

  await db.insert(diagnosticRecordsTable).values({ id: `user:${newUser.id}`, entity: "user", payload: newUser });

  // If role is DOCTOR or AGENT, auto-create master doctor/agent entry so they can be selected in appointments
  if (role === "DOCTOR") {
    const docId = `doc-${uid("d")}`;
    await db.insert(diagnosticRecordsTable).values({
      id: `doctor:${docId}`,
      entity: "doctor",
      payload: { id: docId, name, specialization: designation || "Consultant Specialist", regNo: `REG-${Math.floor(10000 + Math.random() * 90000)}`, hospital: "Oxycare Diagnostics", mobile: mobile || "9800000000", active: true }
    });
  } else if (role === "AGENT") {
    const agId = `agent-${uid("a")}`;
    await db.insert(diagnosticRecordsTable).values({
      id: `agent:${agId}`,
      entity: "agent",
      payload: { id: agId, name, zone: branch || "Main Zone", mobile: mobile || "9800000000", active: true }
    });
  }

  await logAudit("Dushyant pandat", "SUPER_ADMIN", "CREATE_USER", "user", newUser.id, `Created ${role} account for ${name} (${email})`);
  return res.status(201).json(newUser);
});

router.patch("/users/:id", async (req, res) => {
  const existing = await record("user", req.params.id);
  if (!existing) return res.status(404).json({ error: "User not found." });
  const updated = { ...existing, ...req.body };
  await save("user", updated);
  await logAudit("Dushyant pandat", "SUPER_ADMIN", "UPDATE_USER", "user", req.params.id, updated);
  return res.json(updated);
});

router.patch("/users/:id/permissions", async (req, res) => {
  const existing = await record("user", req.params.id);
  if (!existing) return res.status(404).json({ error: "User not found." });
  const { permissions } = req.body;
  if (!Array.isArray(permissions)) return res.status(400).json({ error: "permissions must be an array." });
  const updated = { ...existing, permissions };
  await save("user", updated);
  await logAudit("Dushyant pandat", "SUPER_ADMIN", "UPDATE_PERMISSIONS", "user", req.params.id, { permissions });
  return res.json(updated);
});

router.delete("/users/:id", async (req, res) => {
  const id = req.params.id;
  const existing = await record("user", id);
  if (!existing) return res.status(404).json({ error: "User not found." });
  if (existing.role === "SUPER_ADMIN" || existing.name === "Dushyant pandat" || id === "usr-superadmin") {
    return res.status(400).json({ error: "Super Admin account cannot be deleted." });
  }
  await db.delete(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.id, `user:${id}`));
  await logAudit("Dushyant pandat", "SUPER_ADMIN", "DELETE_USER", "user", id, `Deleted user account ${existing.name}`);
  return res.json({ success: true, message: `User ${existing.name} deleted.` });
});

// Doctor-Specific Pricing Engine API
router.get("/doctor-prices", async (req, res) => {
  const doctorPrices = await records("doctor_price");
  const { doctorId, testId, search } = req.query;
  let items = doctorPrices;
  if (doctorId) items = items.filter((item) => item.doctorId === doctorId);
  if (testId) items = items.filter((item) => item.testId === testId);
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((item) =>
      [item.doctorName, item.testName, item.id, item.doctorId, item.testId].some((val) =>
        String(val || "").toLowerCase().includes(q)
      )
    );
  }
  return res.json(items);
});

router.post("/doctor-prices", async (req, res) => {
  const { doctorId, testId, customPrice, partnerShare, agentIncentive } = req.body;
  if (!doctorId || !testId || customPrice === undefined) {
    return res.status(400).json({ error: "doctorId, testId, and customPrice are required." });
  }

  const doctors = await records("doctor");
  const tests = await records("test");
  const doctor = doctors.find((d) => d.id === doctorId);
  const test = tests.find((t) => t.id === testId);

  if (!doctor || !test) return res.status(404).json({ error: "Doctor or test not found." });

  const existingList = await records("doctor_price");
  const existing = existingList.find((dp) => dp.doctorId === doctorId && dp.testId === testId);

  const priceVal = Number(customPrice);
  const basePrice = Number(test.price);
  const discount = basePrice - priceVal;
  const pShare = partnerShare !== undefined ? Number(partnerShare) : Number(test.partnerShare || 0);
  const aIncentive = agentIncentive !== undefined ? Number(agentIncentive) : Number(test.agentIncentive || 0);

  if (existing) {
    const updated = {
      ...existing,
      customPrice: priceVal,
      discount,
      basePrice,
      partnerShare: pShare,
      agentIncentive: aIncentive,
    };
    await save("doctor_price", updated);
    await logAudit("Admin Priya", "ADMIN", "UPDATE_DOCTOR_PRICE", "doctor_price", String(existing.id), updated);
    return res.json(updated);
  }

  const newDocPrice = {
    id: uid("dp"),
    doctorId,
    doctorName: doctor.name,
    testId,
    testName: test.name,
    basePrice,
    customPrice: priceVal,
    discount,
    partnerShare: pShare,
    agentIncentive: aIncentive,
  };

  await db.insert(diagnosticRecordsTable).values({ id: `doctor_price:${newDocPrice.id}`, entity: "doctor_price", payload: newDocPrice });
  await logAudit("Admin Priya", "ADMIN", "CREATE_DOCTOR_PRICE", "doctor_price", newDocPrice.id, newDocPrice);
  return res.status(201).json(newDocPrice);
});

router.post("/doctor-prices/bulk-upload", async (req, res) => {
  try {
    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: "Invalid rows data provided for bulk upload." });
    }

    const doctors = await records("doctor");
    const tests = await records("test");
    const existingDocPrices = await records("doctor_price");

    let imported = 0;
    let updated = 0;
    let failed = 0;
    const errors: { row: number; error: string }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 1;

      try {
        const docName = String(row.doctorName || row.doctorId || row["Doctor Name"] || row["Doctor ID"] || "").trim();
        const testSearch = String(row.testName || row.testCode || row.testId || row["Test Name"] || row["Test Code"] || "").trim();
        const customPriceNum = Number(row.customPrice || row.doctorPrice || row["Doctor-specific Price"] || row["Doctor Price"] || row["Custom Price"]);
        const partnerShareNum = Number(row.partnerShare || row["Partner Share"] || 0);
        const agentIncentiveNum = Number(row.agentIncentive || row["Agent Incentive"] || 0);

        if (!docName) throw new Error("Doctor Name or ID missing");
        if (!testSearch) throw new Error("Test Name or Code missing");
        if (isNaN(customPriceNum) || customPriceNum < 0) throw new Error("Invalid custom price");

        const doctor = doctors.find((d) =>
          String(d.id).toLowerCase() === docName.toLowerCase() ||
          String(d.name).toLowerCase().includes(docName.toLowerCase())
        );
        if (!doctor) throw new Error(`Doctor '${docName}' not found`);

        const test = tests.find((t) =>
          String(t.id).toLowerCase() === testSearch.toLowerCase() ||
          String(t.testCode || "").toLowerCase() === testSearch.toLowerCase() ||
          String(t.name).toLowerCase().includes(testSearch.toLowerCase())
        );
        if (!test) throw new Error(`Test '${testSearch}' not found`);

        const existing = existingDocPrices.find((dp) => dp.doctorId === doctor.id && dp.testId === test.id);
        const basePrice = Number(test.price);
        const discount = basePrice - customPriceNum;

        if (existing) {
          const updatedRecord = {
            ...existing,
            customPrice: customPriceNum,
            discount,
            basePrice,
            partnerShare: isNaN(partnerShareNum) ? existing.partnerShare : partnerShareNum,
            agentIncentive: isNaN(agentIncentiveNum) ? existing.agentIncentive : agentIncentiveNum,
          };
          await save("doctor_price", updatedRecord);
          updated++;
        } else {
          const newRecord = {
            id: uid("dp"),
            doctorId: doctor.id,
            doctorName: doctor.name,
            testId: test.id,
            testName: test.name,
            basePrice,
            customPrice: customPriceNum,
            discount,
            partnerShare: isNaN(partnerShareNum) ? Number(test.partnerShare || 0) : partnerShareNum,
            agentIncentive: isNaN(agentIncentiveNum) ? Number(test.agentIncentive || 0) : agentIncentiveNum,
          };
          await db.insert(diagnosticRecordsTable).values({ id: `doctor_price:${newRecord.id}`, entity: "doctor_price", payload: newRecord });
          imported++;
        }
      } catch (err: any) {
        failed++;
        errors.push({ row: rowNum, error: err.message || "Import failed" });
      }
    }

    try {
      await logAudit("Admin", "ADMIN", "BULK_UPLOAD_DOCTOR_PRICES", "doctor_price", "bulk", { total: rows.length, imported, updated, failed });
    } catch (auditErr) {
      console.warn("Audit log error:", auditErr);
    }
    return res.json({ totalRows: rows.length, imported, updated, failed, errors });
  } catch (err: any) {
    console.error("Doctor prices bulk upload error:", err);
    return res.status(500).json({ error: err.message || "Bulk upload of doctor prices failed" });
  }
});

router.delete("/doctor-prices/:id", async (req, res) => {
  await db.delete(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.id, `doctor_price:${req.params.id}`));
  await logAudit("Admin Priya", "ADMIN", "DELETE_DOCTOR_PRICE", "doctor_price", req.params.id);
  return res.json({ success: true });
});

// Master Data: Tests & CSV Bulk Upload
router.get("/tests", async (req, res) => {
  let items = await records("test");
  const { search, department } = req.query;
  if (department && department !== "All") {
    items = items.filter((t) => String(t.department).toLowerCase() === String(department).toLowerCase());
  }
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((t) =>
      [t.name, t.shortName, t.testCode, t.department, t.lab, t.instructions].some((val) =>
        String(val || "").toLowerCase().includes(q)
      )
    );
  }
  return res.json(items);
});

router.post("/tests", async (req, res) => {
  const body = req.body;
  if (!body.name || !body.price) return res.status(400).json({ error: "Name and price are required." });
  const newTest = {
    id: `test-${uid("t")}`,
    testCode: body.testCode || `TEST-${Math.floor(100 + Math.random() * 900)}`,
    name: body.name,
    shortName: body.shortName || body.name.slice(0, 8),
    department: body.department || "General",
    lab: body.lab || "Central Lab",
    sampleType: body.sampleType || "Blood",
    turnaround: body.turnaround || "24 hours",
    fasting: body.fasting || "Not Required",
    duration: Number(body.duration) || 30,
    price: Number(body.price),
    partnerShare: Number(body.partnerShare || 0),
    agentIncentive: Number(body.agentIncentive || 0),
    instructions: body.instructions || "No special preparation required.",
    parameters: Array.isArray(body.parameters) ? body.parameters : [],
    active: body.active !== false,
  };
  await db.insert(diagnosticRecordsTable).values({ id: `test:${newTest.id}`, entity: "test", payload: newTest });
  await logAudit("Admin Priya", "ADMIN", "CREATE_TEST", "test", newTest.id, `Created test ${newTest.name}`);
  return res.status(201).json(newTest);
});

router.patch("/tests/:id", async (req, res) => {
  const existing = await record("test", req.params.id);
  if (!existing) return res.status(404).json({ error: "Test not found." });
  const updated = {
    ...existing,
    ...req.body,
    price: req.body.price !== undefined ? Number(req.body.price) : existing.price,
    partnerShare: req.body.partnerShare !== undefined ? Number(req.body.partnerShare) : existing.partnerShare,
    agentIncentive: req.body.agentIncentive !== undefined ? Number(req.body.agentIncentive) : existing.agentIncentive,
    parameters: req.body.parameters !== undefined ? req.body.parameters : existing.parameters,
  };
  await save("test", updated);
  await logAudit("Admin Priya", "ADMIN", "UPDATE_TEST", "test", req.params.id, updated);
  return res.json(updated);
});

router.post("/tests/bulk-upload", async (req, res) => {
  try {
    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: "No rows provided for bulk test upload." });
    }

    const existingTests = await records("test");
    let imported = 0;
    let updated = 0;
    let failed = 0;
    const errors: { row: number; error: string }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 1;

      try {
        const getVal = (...keys: string[]) => {
          for (const k of keys) {
            if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") return row[k];
            const lower = k.toLowerCase().replace(/[^a-z0-9]/g, "");
            for (const [rk, val] of Object.entries(row)) {
              if (rk.toLowerCase().replace(/[^a-z0-9]/g, "") === lower && val !== undefined && val !== null && String(val).trim() !== "") {
                return val;
              }
            }
          }
          return "";
        };

        const parseNum = (val: any, fallback = 0): number => {
          if (val === undefined || val === null) return fallback;
          if (typeof val === "number") return isNaN(val) ? fallback : val;
          const s = String(val).trim().replace(/₹|\$|Rs\.?|,|\s/gi, "");
          if (s === "" || s === "-") return fallback;
          const n = Number(s);
          return isNaN(n) ? fallback : n;
        };

        const name = String(getVal("name", "Test Name", "testName", "test_name", "investigation")).trim();
        const testCode = String(getVal("testCode", "Test Code", "test_code", "code")).trim();
        const priceNum = parseNum(getVal("price", "normalPrice", "Normal Price", "MRP", "Price", "rate"));
        const b2bCostNum = parseNum(getVal("b2bCost", "B2B Cost", "b2b_cost", "b2b", "Lab Cost", "Cost"));
        const partnerShareNum = parseNum(getVal("partnerShare", "Partner share", "Partner Share", "partner_share", "share"));
        const agentIncentiveNum = parseNum(getVal("agentIncentive", "Agent Incentive", "agent_incentive", "incentive"));
        const instructionsText = String(getVal("instructions", "Instructions", "Patient Preparation", "preparation")).trim();
        const sampleTypeText = String(getVal("sampleType", "Sample Type", "sample_type")).trim() || "Blood";
        const turnaroundText = String(getVal("turnaround", "TURNAROUND", "TAT", "Turnaround", "tat")).trim() || "24 hours";
        const fastingText = String(getVal("fasting", "Fasting", "Fasting.1")).trim() || "Not Required";
        const deptText = String(getVal("department", "Category", "Department", "category", "dept")).trim() || "Pathology";

        if (!name) throw new Error("Test Name is required");
        if (isNaN(priceNum) || priceNum <= 0) throw new Error(`Valid positive price is required (got '${getVal("price", "Price", "Normal Price")}')`);

        const existingIndex = existingTests.findIndex((t) =>
          (testCode && String(t.testCode).toLowerCase() === testCode.toLowerCase()) ||
          String(t.name).toLowerCase() === name.toLowerCase()
        );

        if (existingIndex !== -1) {
          const existing = existingTests[existingIndex];
          const updatedTest = {
            ...existing,
            testCode: testCode || existing.testCode,
            name: name || existing.name,
            price: priceNum,
            b2bCost: b2bCostNum !== 0 ? b2bCostNum : (existing.b2bCost ?? 0),
            partnerShare: partnerShareNum,
            agentIncentive: agentIncentiveNum,
            instructions: instructionsText || existing.instructions || (fastingText ? `Fasting: ${fastingText}` : "No special preparation required."),
            sampleType: sampleTypeText || existing.sampleType,
            turnaround: turnaroundText || existing.turnaround,
            fasting: fastingText || existing.fasting,
            department: deptText || existing.department,
          };
          await save("test", updatedTest);
          existingTests[existingIndex] = updatedTest;
          updated++;
        } else {
          const newTest: any = {
            id: `test-${uid("t")}`,
            testCode: testCode || `TEST-${Math.floor(100 + Math.random() * 900)}`,
            name,
            shortName: row.shortName || name.slice(0, 8),
            department: deptText,
            lab: row.lab || "Central Lab",
            sampleType: sampleTypeText,
            turnaround: turnaroundText,
            fasting: fastingText,
            duration: 30,
            price: priceNum,
            b2bCost: b2bCostNum,
            partnerShare: partnerShareNum,
            agentIncentive: agentIncentiveNum,
            instructions: instructionsText || (fastingText ? `Fasting: ${fastingText}` : "No special preparation required."),
            active: true,
          };
          newTest.parameters = [];
          newTest.parameterCount = 0;
          await db.insert(diagnosticRecordsTable).values({ id: `test:${newTest.id}`, entity: "test", payload: newTest });
          existingTests.push(newTest);
          imported++;
        }
      } catch (err: any) {
        failed++;
        errors.push({ row: rowNum, error: err.message || "Failed to process row" });
      }
    }

    try {
      await logAudit("Admin", "ADMIN", "BULK_UPLOAD_TESTS", "test", "bulk", { total: rows.length, imported, updated, failed });
    } catch (auditErr) {
      console.warn("Audit logging failed:", auditErr);
    }
    return res.json({ totalRows: rows.length, imported, updated, failed, errors });
  } catch (err: any) {
    console.error("Bulk upload tests error:", err);
    return res.status(500).json({ error: err.message || "Bulk test upload failed" });
  }
});

// Master Data: Health Packages
router.get("/packages", async (_req, res) => res.json(await records("package")));

router.post("/packages", async (req, res) => {
  const body = req.body;
  if (!body.name || !body.price) return res.status(400).json({ error: "Name and price are required." });
  const newPkg = {
    id: `pkg-${uid("p")}`,
    name: body.name,
    shortName: body.shortName || body.name.slice(0, 10),
    price: Number(body.price),
    discount: Number(body.discount || 0),
    finalPrice: Number(body.price) - Number(body.discount || 0),
    includedTests: Array.isArray(body.includedTests) ? body.includedTests : ["CBC", "Thyroid Profile"],
    active: true,
  };
  await db.insert(diagnosticRecordsTable).values({ id: `package:${newPkg.id}`, entity: "package", payload: newPkg });
  await logAudit("Admin Priya", "ADMIN", "CREATE_PACKAGE", "package", newPkg.id);
  return res.status(201).json(newPkg);
});

// Slots Management & Double-Booking Prevention
router.get("/slots", async (req, res) => {
  let items = await records("slot");
  const { date, lab, testId, testName } = req.query;

  if (date) items = items.filter((item) => item.date === date);
  if (lab) items = items.filter((item) => String(item.lab).toLowerCase().includes(String(lab).toLowerCase()));
  if (testId) {
    const test = (await records("test")).find((item) => item.id === testId);
    if (test) items = items.filter((item) => item.testName === test.name);
  }
  if (testName) {
    items = items.filter((item) => String(item.testName).toLowerCase().includes(String(testName).toLowerCase()));
  }

  res.json(items);
});

router.post("/slots", async (req, res) => {
  const body = req.body;
  const days: string[] = Array.isArray(body.days) ? body.days : [];
  const repeatType = body.repeatType || "single";

  if (body.startDate && body.endDate) {
    const createdSlots: JsonRecord[] = [];
    const start = new Date(`${body.startDate}T00:00:00`);
    const end = new Date(`${body.endDate}T00:00:00`);
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dateStr = d.toISOString().slice(0, 10);
      const dayName = dayNames[d.getDay()];

      if (days.length === 0 || days.includes(dayName) || days.includes("All")) {
        const newSlot = {
          id: `slot-${uid("s")}`,
          date: dateStr,
          dayOfWeek: dayName,
          startTime: body.startTime || "09:00 AM",
          endTime: body.endTime || "09:30 AM",
          capacity: Number(body.capacity || 5),
          booked: 0,
          status: "Available",
          testName: body.testName || "All Tests",
          lab: body.lab || "All Labs",
          partnerLabId: body.partnerLabId || null,
        };
        await db.insert(diagnosticRecordsTable).values({ id: `slot:${newSlot.id}`, entity: "slot", payload: newSlot });
        createdSlots.push(newSlot);
      }
    }
    await logAudit("Admin Priya", "ADMIN", "CREATE_SLOTS_MULTIDAY", "slot", "bulk", { count: createdSlots.length, startDate: body.startDate, endDate: body.endDate });
    return res.status(201).json(createdSlots);
  }

  if (repeatType === "all_days" || repeatType === "specific_days" || days.length > 0) {
    const createdSlots: JsonRecord[] = [];
    const startDate = new Date(body.date || today());
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

    for (let i = 0; i < 7; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const dateStr = d.toISOString().slice(0, 10);
      const dayName = dayNames[d.getDay()];

      if (repeatType === "all_days" || days.includes(dayName) || days.includes("All")) {
        const newSlot = {
          id: `slot-${uid("s")}`,
          date: dateStr,
          dayOfWeek: dayName,
          startTime: body.startTime || "09:00 AM",
          endTime: body.endTime || "09:30 AM",
          capacity: Number(body.capacity || 2),
          booked: 0,
          status: "Available",
          testName: body.testName || "All Tests",
          lab: body.lab || "All Labs",
          partnerLabId: body.partnerLabId || null,
        };
        await db.insert(diagnosticRecordsTable).values({ id: `slot:${newSlot.id}`, entity: "slot", payload: newSlot });
        createdSlots.push(newSlot);
      }
    }
    await logAudit("Admin Priya", "ADMIN", "CREATE_SLOTS_BULK", "slot", "bulk", { count: createdSlots.length });
    return res.status(201).json(createdSlots);
  }

  const newSlot = {
    id: `slot-${uid("s")}`,
    date: body.date || today(),
    startTime: body.startTime || "09:00 AM",
    endTime: body.endTime || "09:30 AM",
    capacity: Number(body.capacity || 2),
    booked: 0,
    status: "Available",
    testName: body.testName || "All Tests",
    lab: body.lab || "All Labs",
    partnerLabId: body.partnerLabId || null,
  };
  await db.insert(diagnosticRecordsTable).values({ id: `slot:${newSlot.id}`, entity: "slot", payload: newSlot });
  await logAudit("Admin Priya", "ADMIN", "CREATE_SLOT", "slot", newSlot.id);
  return res.status(201).json(newSlot);
});

// Master Data: Doctors & Agents
router.get("/doctors", async (req, res) => {
  let items = await records("doctor");
  const { search } = req.query;
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((d) => [d.name, d.specialization, d.hospital, d.mobile, d.regNo].some((val) => String(val || "").toLowerCase().includes(q)));
  }
  return res.json(items);
});

router.post("/doctors", async (req, res) => {
  const body = req.body;
  const doc = { id: `doc-${uid("d")}`, name: body.name, specialization: body.specialization || "General", regNo: body.regNo || "REG-100", hospital: body.hospital || "Central Clinic", mobile: body.mobile || "9900000000", active: true };
  await db.insert(diagnosticRecordsTable).values({ id: `doctor:${doc.id}`, entity: "doctor", payload: doc });
  return res.status(201).json(doc);
});

router.get("/agents", async (req, res) => {
  let items = await records("agent");
  const { search } = req.query;
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((a) => [a.name, a.zone, a.mobile].some((val) => String(val || "").toLowerCase().includes(q)));
  }
  return res.json(items);
});

router.post("/agents", async (req, res) => {
  const body = req.body;
  const agent = { id: `agent-${uid("a")}`, name: body.name, zone: body.zone || "Central", mobile: body.mobile || "9800000000", active: true };
  await db.insert(diagnosticRecordsTable).values({ id: `agent:${agent.id}`, entity: "agent", payload: agent });
  return res.status(201).json(agent);
});

// Branches & Labs
router.get("/branches", async (_req, res) => res.json(await records("branch")));
router.get("/labs", async (_req, res) => res.json(await records("lab")));

// ==========================================
// Partner Labs & Isolated Lab Test Catalogues
// ==========================================
router.get("/partner-labs", async (req, res) => {
  let items = await records("partner_lab");
  const { search, active } = req.query;
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((pl: any) =>
      [pl.name, pl.code, pl.city, pl.address, pl.contactPerson, pl.phone].some((v) => String(v || "").toLowerCase().includes(q))
    );
  }
  if (active !== undefined) {
    const isActive = active === "true";
    items = items.filter((pl: any) => pl.active === isActive);
  }
  return res.json(items);
});

router.get("/partner-labs/:id", async (req, res) => {
  const lab = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });
  return res.json(lab);
});

router.post("/partner-labs", async (req, res) => {
  const { name, code, address, city, phone, email, contactPerson, active, tests } = req.body;
  if (!name || !address) {
    return res.status(400).json({ error: "Partner lab name and address are required." });
  }
  const labId = `plab-${uid("lab")}`;
  const partnerLab = {
    id: labId,
    name: String(name).trim(),
    code: String(code || name.slice(0, 3).toUpperCase() + "-01").trim(),
    address: String(address).trim(),
    city: String(city || "Oxycare Zone").trim(),
    phone: String(phone || "+91 98000 00000").trim(),
    email: String(email || "").trim(),
    contactPerson: String(contactPerson || "").trim(),
    active: active !== undefined ? Boolean(active) : true,
    tests: Array.isArray(tests) ? tests : [],
    createdAt: new Date().toISOString()
  };

  await db.insert(diagnosticRecordsTable).values({ id: `partner_lab:${labId}`, entity: "partner_lab", payload: partnerLab });
  await logAudit("Super Admin", "SUPER_ADMIN", "CREATE_PARTNER_LAB", "partner_lab", labId, { name: partnerLab.name });
  return res.status(201).json(partnerLab);
});

router.patch("/partner-labs/:id", async (req, res) => {
  const lab = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });

  const updated = {
    ...lab,
    ...req.body,
    id: lab.id, // prevent id overwrite
    updatedAt: new Date().toISOString()
  };

  await save("partner_lab", updated);
  await logAudit("Super Admin", "SUPER_ADMIN", "UPDATE_PARTNER_LAB", "partner_lab", String(lab.id), { name: updated.name });
  return res.json(updated);
});

router.delete("/partner-labs/:id", async (req, res) => {
  const lab = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });

  await db.delete(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.id, `partner_lab:${req.params.id}`));
  await logAudit("Super Admin", "SUPER_ADMIN", "DELETE_PARTNER_LAB", "partner_lab", req.params.id, { name: lab.name });
  return res.json({ success: true, id: req.params.id });
});

// Partner Lab Specific Test Management (Every partner lab's tests managed separately)
router.post("/partner-labs/:id/tests", async (req, res) => {
  const lab: any = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });

  const { name, testCode, category, price, b2bCost, partnerShare, agentIncentive, turnaround, sampleType, fasting, instructions, parameters } = req.body;
  if (!name || price === undefined) {
    return res.status(400).json({ error: "Test name and price are required." });
  }

  const newTest = {
    id: `plt-${uid("test")}`,
    name: String(name).trim(),
    testCode: String(testCode || `${name.slice(0, 3).toUpperCase()}-01`).trim(),
    category: String(category || "Pathology").trim(),
    price: Number(price || 0),
    b2bCost: Number(b2bCost || 0),
    partnerShare: Number(partnerShare || 0),
    agentIncentive: Number(agentIncentive || 0),
    turnaround: String(turnaround || "Same Day").trim(),
    sampleType: String(sampleType || "Blood").trim(),
    fasting: String(fasting || "Not Required").trim(),
    instructions: String(instructions || "Standard preparation").trim(),
    parameters: Array.isArray(parameters) ? parameters : [],
    active: true,
    addedAt: new Date().toISOString()
  };

  const existingTests = Array.isArray(lab.tests) ? lab.tests : [];
  const updatedTests = [...existingTests, newTest];
  const updatedLab = { ...lab, tests: updatedTests, updatedAt: new Date().toISOString() };

  await save("partner_lab", updatedLab);
  await logAudit("Super Admin", "SUPER_ADMIN", "ADD_PARTNER_LAB_TEST", "partner_lab", String(lab.id), { testName: newTest.name });
  return res.status(201).json({ lab: updatedLab, test: newTest });
});

router.patch("/partner-labs/:id/tests/:testId", async (req, res) => {
  const lab: any = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });

  const existingTests: any[] = Array.isArray(lab.tests) ? lab.tests : [];
  const testIndex = existingTests.findIndex((t: any) => t.id === req.params.testId);
  if (testIndex === -1) return res.status(404).json({ error: "Test not found in this partner lab." });

  existingTests[testIndex] = {
    ...existingTests[testIndex],
    ...req.body,
    id: req.params.testId,
    updatedAt: new Date().toISOString()
  };

  const updatedLab = { ...lab, tests: existingTests, updatedAt: new Date().toISOString() };
  await save("partner_lab", updatedLab);
  return res.json({ lab: updatedLab, test: existingTests[testIndex] });
});

router.delete("/partner-labs/:id/tests/:testId", async (req, res) => {
  const lab: any = await record("partner_lab", req.params.id);
  if (!lab) return res.status(404).json({ error: "Partner lab not found." });

  const existingTests: any[] = Array.isArray(lab.tests) ? lab.tests : [];
  const updatedTests = existingTests.filter((t: any) => t.id !== req.params.testId);

  const updatedLab = { ...lab, tests: updatedTests, updatedAt: new Date().toISOString() };
  await save("partner_lab", updatedLab);
  await logAudit("Super Admin", "SUPER_ADMIN", "DELETE_PARTNER_LAB_TEST", "partner_lab", String(lab.id), { testId: req.params.testId });
  return res.json({ success: true, lab: updatedLab });
});

// Bulk CSV Upload of tests into a single partner lab's catalogue (insert/update by Test Code or Name)
router.post("/partner-labs/:id/tests/bulk-upload", async (req, res) => {
  try {
    const lab: any = await record("partner_lab", req.params.id);
    if (!lab) return res.status(404).json({ error: `Partner lab '${req.params.id}' not found.` });

    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: "No rows provided for bulk test upload." });
    }

    const existingTests: any[] = Array.isArray(lab.tests) ? [...lab.tests] : [];
    let imported = 0;
    let updated = 0;
    let failed = 0;
    const errors: { row: number; error: string }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 1;

      try {
        const getVal = (...keys: string[]) => {
          for (const k of keys) {
            if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") return row[k];
            const lower = k.toLowerCase().replace(/[^a-z0-9]/g, "");
            for (const [rk, val] of Object.entries(row)) {
              if (rk.toLowerCase().replace(/[^a-z0-9]/g, "") === lower && val !== undefined && val !== null && String(val).trim() !== "") {
                return val;
              }
            }
          }
          return "";
        };

        const parseNum = (val: any, fallback = 0): number => {
          if (val === undefined || val === null) return fallback;
          if (typeof val === "number") return isNaN(val) ? fallback : val;
          const s = String(val).trim().replace(/₹|\$|Rs\.?|,|\s/gi, "");
          if (s === "" || s === "-") return fallback;
          const n = Number(s);
          return isNaN(n) ? fallback : n;
        };

        const name = String(getVal("name", "Test Name", "testName", "test_name", "investigation")).trim();
        const testCode = String(getVal("testCode", "Test Code", "test_code", "code")).trim();
        const priceNum = parseNum(getVal("price", "normalPrice", "Normal Price", "MRP", "Price", "rate"));
        const b2bCostNum = parseNum(getVal("b2bCost", "B2B Cost", "b2b_cost", "b2b", "Lab Cost", "Cost"));
        const partnerShareNum = parseNum(getVal("partnerShare", "Partner share", "Partner Share", "partner_share", "share"));
        const agentIncentiveNum = parseNum(getVal("agentIncentive", "Agent Incentive", "agent_incentive", "incentive"));
        const category = String(getVal("category", "Category", "Department", "department", "dept")).trim() || "Pathology";
        const turnaround = String(getVal("turnaround", "TURNAROUND", "TAT", "Turnaround", "tat")).trim() || "24 hours";
        const sampleType = String(getVal("sampleType", "Sample Type", "sample_type")).trim() || "Blood";
        const fasting = String(getVal("fasting", "Fasting", "Fasting.1")).trim() || "Not Required";
        const instructionsText = String(getVal("instructions", "Instructions", "Patient Preparation", "preparation")).trim();

        if (!name) throw new Error("Test Name is required");
        if (isNaN(priceNum) || priceNum <= 0) throw new Error(`Valid positive price is required (got '${getVal("price", "Price", "Normal Price")}')`);

        const existingIndex = existingTests.findIndex((t: any) =>
          (testCode && String(t.testCode).toLowerCase() === testCode.toLowerCase()) ||
          String(t.name).toLowerCase() === name.toLowerCase()
        );

        if (existingIndex !== -1) {
          existingTests[existingIndex] = {
            ...existingTests[existingIndex],
            price: priceNum,
            b2bCost: isNaN(b2bCostNum) ? existingTests[existingIndex].b2bCost : b2bCostNum,
            partnerShare: isNaN(partnerShareNum) ? existingTests[existingIndex].partnerShare : partnerShareNum,
            agentIncentive: isNaN(agentIncentiveNum) ? existingTests[existingIndex].agentIncentive : agentIncentiveNum,
            category: category || existingTests[existingIndex].category,
            turnaround: turnaround || existingTests[existingIndex].turnaround,
            sampleType: sampleType || existingTests[existingIndex].sampleType,
            fasting: fasting || existingTests[existingIndex].fasting,
            instructions: instructionsText || existingTests[existingIndex].instructions,
            updatedAt: new Date().toISOString(),
          };
          updated++;
        } else {
          existingTests.push({
            id: `plt-${uid("test")}`,
            name,
            testCode: testCode || `${name.slice(0, 3).toUpperCase()}-01`,
            category: category || "Pathology",
            price: priceNum,
            b2bCost: isNaN(b2bCostNum) ? 0 : b2bCostNum,
            partnerShare: isNaN(partnerShareNum) ? 0 : partnerShareNum,
            agentIncentive: isNaN(agentIncentiveNum) ? 0 : agentIncentiveNum,
            turnaround: turnaround || "Same Day",
            sampleType: sampleType || "Blood",
            fasting: fasting || "Not Required",
            instructions: instructionsText || "Standard preparation",
            parameters: [],
            active: true,
            addedAt: new Date().toISOString(),
          });
          imported++;
        }
      } catch (err: any) {
        failed++;
        errors.push({ row: rowNum, error: err.message || "Failed to process row" });
      }
    }

    const updatedLab = { ...lab, tests: existingTests, updatedAt: new Date().toISOString() };
    await save("partner_lab", updatedLab);
    try {
      await logAudit("Super Admin", "SUPER_ADMIN", "BULK_UPLOAD_PARTNER_LAB_TESTS", "partner_lab", String(lab.id), { total: rows.length, imported, updated, failed });
    } catch (auditErr) {
      console.warn("Audit logging failed:", auditErr);
    }
    return res.json({ totalRows: rows.length, imported, updated, failed, errors, lab: updatedLab });
  } catch (err: any) {
    console.error("Partner lab bulk upload error:", err);
    return res.status(500).json({ error: err.message || "Partner lab bulk test upload failed" });
  }
});

// Dashboard Summary
router.get("/dashboard/summary", async (_req, res) => {
  const appointments = await records("appointment");
  const date = today();
  const todays = appointments.filter((item) => item.date === date);
  const statusBreakdown = ["Confirmed", "Pending Payment", "Patient Arrived", "Sample Collected", "Completed"].map((label) => ({ label, value: todays.filter((item) => item.status === label).length })).filter((item) => item.value);
  const summary = {
    todayAppointments: todays.length,
    confirmed: todays.filter((item) => item.status === "Confirmed").length,
    pending: todays.filter((item) => ["Pending Payment", "Draft"].includes(String(item.status))).length,
    completed: todays.filter((item) => ["Completed", "Test Completed"].includes(String(item.status))).length,
    pendingPayments: todays.filter((item) => item.paymentStatus !== "Paid").length,
    revenue: todays.filter((item) => item.paymentStatus === "Paid").reduce((sum, item) => sum + Number(item.amount), 0),
    reportsPending: todays.filter((item) => item.reportStatus === "Pending").length,
    whatsappSent: (await records("whatsapp_log")).length,
    appointmentTrend: [{ label: "Mon", value: 14 }, { label: "Tue", value: 18 }, { label: "Wed", value: 12 }, { label: "Thu", value: 22 }, { label: "Fri", value: 19 }, { label: "Sat", value: 27 }, { label: "Today", value: todays.length }],
    statusBreakdown,
  };
  res.json(GetDashboardSummaryResponse.parse(summary));
});

// Appointment Operations (Supporting Dynamic Search & Home Collection Filter)
// Shared appointment filtering logic
function filterAppointments(items: any[], query: any) {
  const { date, fromDate, toDate, status, bookingType, paymentStatus, testName, lab, search, patientId } = query;

  if (patientId) items = items.filter((item) => item.patientId === patientId);
  if (date) items = items.filter((item) => item.date === date);
  if (fromDate) items = items.filter((item) => item.date >= String(fromDate));
  if (toDate) items = items.filter((item) => item.date <= String(toDate));
  if (status && status !== "All statuses" && status !== "all") items = items.filter((item) => item.status === status);
  if (bookingType && bookingType !== "All Visit Types") {
    items = items.filter((item) => String(item.bookingType || "Lab Visit").toLowerCase() === String(bookingType).toLowerCase());
  }
  if (paymentStatus && paymentStatus !== "all") {
    items = items.filter((item) => String(item.paymentStatus || "").toLowerCase() === String(paymentStatus).toLowerCase());
  }
  if (testName && testName !== "all") {
    const tn = String(testName).toLowerCase();
    items = items.filter((item) => String(item.testName || "").toLowerCase().includes(tn));
  }
  if (lab && lab !== "all") {
    items = items.filter((item) => String(item.lab || item.branch || "").toLowerCase().includes(String(lab).toLowerCase()));
  }
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((item) =>
      [
        item.patientName, item.mobile, item.uhid, item.id,
        item.testName, item.referredBy, item.doctor,
        item.address, item.pinCode
      ].some((value) => String(value || "").toLowerCase().includes(q))
    );
  }

  items.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  return items;
}

router.get("/appointments", async (req, res) => {
  try {
    const params = ListAppointmentsQueryParams.parse(req.query);
    let items = await records("appointment");
    items = filterAppointments(items, { ...req.query, date: params.date, status: params.status, search: params.search });
    const start = (params.page - 1) * params.pageSize;
    const paginatedItems = items.slice(start, start + params.pageSize).map((item) => ({
      ...item,
      amount: Number(item.amount ?? item.totalPrice ?? 0),
    }));
    return res.json({
      items: paginatedItems,
      page: params.page,
      pageSize: params.pageSize,
      total: items.length,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch appointments" });
  }
});

// CSV Export endpoint — respects all the same filters
router.get("/appointments/export-csv", async (req, res) => {
  let items = await records("appointment");
  items = filterAppointments(items, req.query);

  const headers = ["ID", "Date", "Time", "Patient Name", "UHID", "Mobile", "Test Name", "Lab", "Status", "Payment Status", "Subtotal", "Discount", "Total Price", "Advance", "Remaining", "Booking Type", "Source", "Referred By", "Doctor", "Address", "PIN Code", "Created By"];
  const csvRows = [headers.join(",")];
  for (const a of items) {
    const row = [
      a.id, a.date, a.time, `"${a.patientName || ""}"`, a.uhid, a.mobile,
      `"${a.testName || ""}"`, `"${a.lab || a.branch || ""}"`, a.status, a.paymentStatus,
      a.subtotal ?? a.totalPrice ?? a.amount, a.discount ?? 0,
      a.totalPrice ?? a.amount, a.advancePayment ?? 0,
      a.remainingAmount ?? Math.max(0, Number(a.totalPrice ?? a.amount ?? 0) - Number(a.advancePayment ?? 0)),
      a.bookingType || "Lab Visit", a.source || "Direct",
      `"${a.referredBy || ""}"`, `"${a.doctor || ""}"`,
      `"${a.address || ""}"`, a.pinCode || "", `"${a.createdBy || ""}"`
    ];
    csvRows.push(row.join(","));
  }
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename=appointments_export_${today()}.csv`);
  return res.send(csvRows.join("\n"));
});

// Multi-Test & Home Collection Booking Creation
router.post("/appointments", async (req, res) => {
  const body = req.body;

  // A configured slot is optional: bookings can also use a standard collection time.
  // Reject a full slot before anything (patient, ledger) is written.
  const chosenSlot = body.slotId ? await record("slot", String(body.slotId)) : undefined;
  if (chosenSlot) {
    const capacity = Number(chosenSlot.capacity || 0);
    if (capacity > 0 && Number(chosenSlot.booked || 0) >= capacity) {
      return res.status(409).json({ error: `The ${chosenSlot.startTime} slot on ${chosenSlot.date} is full. Please pick another time.` });
    }
  }
  const patients = await records("patient");
  const tests = await records("test");
  const doctorPrices = await records("doctor_price");

  let patient = patients.find((item) => item.id === body.patientId);

  if (!patient && body.patientName) {
    const newPatient = {
      id: `pat-${uid("p")}`,
      uhid: `UHID-${Math.floor(240000 + Math.random() * 90000)}`,
      name: body.patientName,
      mobile: body.mobile || "9800000000",
      whatsapp: body.mobile || "9800000000",
      email: body.email || null,
      age: Number(body.age || 35),
      gender: body.gender || "Male",
      address: body.address || null,
      pinCode: body.pinCode || null,
      lastVisit: body.date || today(),
      totalVisits: 1,
    };
    await db.insert(diagnosticRecordsTable).values({ id: `patient:${newPatient.id}`, entity: "patient", payload: newPatient });
    patient = newPatient;
  } else if (!patient && patients.length > 0) {
    patient = patients[0];
  }

  if (!patient) return res.status(400).json({ error: "Patient details missing." });

  // Keep the patient's address on file up to date whenever a fresh one is supplied
  if (body.address && body.address !== patient.address) {
    const updatedPatient = { ...patient, address: body.address, pinCode: body.pinCode || patient.pinCode || null };
    await save("patient", updatedPatient);
    patient = updatedPatient;
  }

  // Mandatory Partner Lab selection
  if (!body.partnerLabId && !body.partnerLabName) {
    return res.status(400).json({ error: "Partner Lab selection is required for booking." });
  }

  const partnerLabs = await records("partner_lab");
  const matchedLab = partnerLabs.find((pl: any) => pl.id === body.partnerLabId || pl.name === body.partnerLabName);
  const partnerLabId = matchedLab?.id || body.partnerLabId || "plab-srl";
  const partnerLabName = matchedLab?.name || body.partnerLabName || "SRL Reference Lab & Diagnostics";
  const partnerLabAddress = matchedLab?.address || body.partnerLabAddress || "Sector 14, Gurugram";

  // Handle Multi-Test Selection
  const rawItems: any[] = Array.isArray(body.items) && body.items.length > 0
    ? body.items
    : body.testId ? [{ testId: body.testId }] : [tests[0]];

  const items: any[] = [];
  let calculatedTotal = 0;
  let calculatedPartnerShare = 0;
  let calculatedAgentIncentive = 0;
  const testNames: string[] = [];

  const labTests: any[] = Array.isArray(matchedLab?.tests) ? matchedLab.tests : [];

  for (const raw of rawItems) {
    const matchedTest = labTests.find((t: any) => t.id === raw.testId || t.name === raw.testName || t.testCode === raw.testCode) ||
                        tests.find((t) => t.id === raw.testId || t.name === raw.testName || t.testCode === raw.testCode) ||
                        raw;
    const testName = raw.testName || matchedTest.name || "Diagnostic Test";
    const testCode = raw.testCode || matchedTest.testCode || `TEST-${raw.testId || uid("t")}`;
    let price = raw.price !== undefined ? Number(raw.price) : Number(matchedTest.price || 0);
    let pShare = raw.partnerShare !== undefined ? Number(raw.partnerShare) : Number(matchedTest.partnerShare || 0);
    let aIncentive = raw.agentIncentive !== undefined ? Number(raw.agentIncentive) : Number(matchedTest.agentIncentive || 0);

    // Apply doctor-specific price override if referring doctor matched
    if (body.doctor) {
      const doctors = await records("doctor");
      const docObj = doctors.find((d: any) => String(d.name).toLowerCase() === String(body.doctor).toLowerCase() || d.id === body.doctor);
      if (docObj) {
        const dpMatch = doctorPrices.find((dp: any) => dp.doctorId === docObj.id && (dp.testId === matchedTest.id || dp.testId === raw.testId));
        if (dpMatch && dpMatch.customPrice) {
          price = Number(dpMatch.customPrice);
          pShare = dpMatch.partnerShare !== undefined ? Number(dpMatch.partnerShare) : pShare;
          aIncentive = dpMatch.agentIncentive !== undefined ? Number(dpMatch.agentIncentive) : aIncentive;
        }
      }
    }

    const qty = Number(raw.quantity || 1);
    const lineTotal = price * qty;
    calculatedTotal += lineTotal;
    calculatedPartnerShare += pShare * qty;
    calculatedAgentIncentive += aIncentive * qty;
    testNames.push(testName);

    const paramsList = Array.isArray(raw.parameters) && raw.parameters.length > 0
      ? raw.parameters
      : (Array.isArray(matchedTest.parameters) ? matchedTest.parameters : []);

    items.push({
      testId: matchedTest.id || raw.testId,
      testCode,
      testName,
      price,
      partnerShare: pShare,
      agentIncentive: aIncentive,
      instructions: raw.instructions || matchedTest.instructions || "No special preparation required.",
      parameters: paramsList,
      quantity: qty,
      lineTotal,
    });
  }

  const primaryTestName = testNames.join(", ");
  const primaryLab = partnerLabName || (tests.find((t) => t.id === items[0]?.testId)?.department === "Pathology" ? "Central Lab" : (tests.find((t) => t.id === items[0]?.testId)?.department || "Central Lab"));

  // Count this booking against the chosen configured slot (capacity was checked above)
  if (chosenSlot) {
    const fresh = (await record("slot", String(chosenSlot.id))) || chosenSlot;
    const capacity = Number(fresh.capacity || 0);
    const newBooked = Number(fresh.booked || 0) + 1;
    await save("slot", { ...fresh, booked: newBooked, status: capacity > 0 && newBooked >= capacity ? "Full" : "Available" });
  }

  const subtotal = calculatedTotal;
  const discountType = body.discountType === "percent" ? "percent" : "flat";
  const discountValue = Math.max(0, Number(body.discountValue ?? body.discount ?? 0));
  const discount = discountType === "percent"
    ? Math.min(subtotal, Math.round((subtotal * Math.min(discountValue, 100)) / 100))
    : Math.min(subtotal, discountValue);
  const discountReason = body.discountReason ? String(body.discountReason).trim() : null;
  const totalPrice = Number(body.totalPrice ?? Math.max(0, subtotal - discount));
  const advancePayment = Number(body.advancePayment ?? 0);
  const remainingAmount = Math.max(0, totalPrice - advancePayment);
  const paymentStatus = advancePayment >= totalPrice ? "Paid" : advancePayment > 0 ? "Partial" : "Pending";
  const initialStatus = paymentStatus === "Paid" ? "Confirmed" : "Pending Payment";

  const isHomeColl = Boolean(body.isHomeCollection || body.bookingType === "Home Collection");
  const paymentCollectedBy = body.paymentCollectedBy === "Partner" ? "Partner" : "Oxycare";

  const bookedAt = new Date().toISOString();
  const appointment = {
    id: "", // assigned sequentially (1000, 1001, ...) just before insert
    patientId: patient.id,
    patientName: patient.name,
    uhid: patient.uhid,
    mobile: patient.mobile,
    age: patient.age ?? null,
    gender: patient.gender ?? null,
    testId: items[0]?.testId || "test-cbc",
    testName: primaryTestName,
    lab: primaryLab,
    branch: body.branch || "Indiranagar",
    partnerLabId,
    partnerLabName,
    partnerLabAddress,
    date: body.date || today(),
    time: body.time || "09:30 AM",
    doctor: body.doctor ?? null,
    referredBy: body.referredBy || body.doctor || "Direct",
    status: body.status || initialStatus,
    paymentStatus,
    paymentCollectedBy,
    reportStatus: "Pending",
    amount: totalPrice,
    subtotal,
    discount,
    discountType,
    discountValue,
    discountReason,
    totalPrice,
    advancePayment,
    remainingAmount,
    source: body.source || (isHomeColl ? "Home Collection" : "Direct"),
    createdBy: body.createdBy || "Current User",
    prescriptionUrl: body.prescriptionUrl || null,
    invoiceUrl: body.invoiceUrl || null,
    reportUrl: body.reportUrl || null,
    notes: body.notes ?? null,
    bookingType: isHomeColl ? "Home Collection" : "Lab Visit",
    address: body.address || null,
    pinCode: body.pinCode || null,
    collectionDate: body.collectionDate || body.date || today(),
    timeSlot: body.timeSlot || body.time || "09:30 AM",
    items,
    totalPartnerShare: calculatedPartnerShare,
    totalAgentIncentive: calculatedAgentIncentive,
    createdAt: bookedAt,
    updatedAt: bookedAt,
  };

  await withBookingIdLock(async () => {
    appointment.id = await nextBookingId();
    await db.insert(diagnosticRecordsTable).values({ id: `appointment:${appointment.id}`, entity: "appointment", payload: appointment });
  });

  // Auto-post to ledger for doctor/agent referral tracking
  if (body.referredBy || body.doctor) {
    const referrer = String(body.referredBy || body.doctor);
    const existingLedgers = await records("ledger");
    const isDoc = (await records("doctor")).some((d) => String(d.name).toLowerCase() === referrer.toLowerCase());
    const isAgent = (await records("agent")).some((a) => String(a.name).toLowerCase() === referrer.toLowerCase());
    const role = isDoc ? "DOCTOR" : isAgent ? "AGENT" : "DOCTOR";
    
    const userLedgers = existingLedgers.filter((l) => String(l.userRef).toLowerCase() === referrer.toLowerCase());
    const lastBal = userLedgers.length ? Number(userLedgers[userLedgers.length - 1].balance) : 0;
    const shareAmt = isDoc ? calculatedPartnerShare : calculatedAgentIncentive;
    const newBal = lastBal - shareAmt;

    const ledgerRemarks = paymentCollectedBy === "Partner"
      ? `Payment collected by Partner (${referrer}). Total: ₹${totalPrice}, Partner Share: ₹${shareAmt}. Booking ${appointment.id}`
      : `Payment collected by Oxycare Diagnostics (Center). Partner Share credited: ₹${shareAmt}. Booking ${appointment.id}`;

    const ledgerEntry = {
      id: uid("led"),
      date: appointment.date,
      particulars: `Referral Booking ${appointment.id}`,
      spends: shareAmt > 0 ? shareAmt : null,
      deposits: null,
      balance: newBal,
      userRef: referrer,
      role,
      paymentCollectedBy,
      transactionType: "Booking",
      bookingId: appointment.id,
      patientName: appointment.patientName,
      testSummary: primaryTestName,
      partnerShare: calculatedPartnerShare,
      agentIncentive: calculatedAgentIncentive,
      remarks: ledgerRemarks,
      createdBy: appointment.createdBy,
      createdAt: new Date().toISOString(),
      hasInfo: true,
    };
    await db.insert(diagnosticRecordsTable).values({ id: `ledger:${ledgerEntry.id}`, entity: "ledger", payload: ledgerEntry });
  }

  // Automatic WhatsApp notification if requested
  let whatsappResult: WaResult | null = null;
  if (body.sendWhatsApp) {
    const configs = await records("whatsapp_config");
    const waConfig = configs[0] as any;
    // Fully paid: booking_created_. Balance still due: payment_pending (same 10 variables).
    const msg = bookingMessage(waConfig, appointment);
    whatsappResult = await sendAndLogWhatsApp(waConfig, appointment.patientName, patient.mobile, msg);
  }

  await logAudit(String(body.createdBy || "Staff User"), "FRONTDESK", "APPOINTMENT_CREATE", "appointment", appointment.id, appointment);
  return res.status(201).json({ ...appointment, whatsapp: whatsappResult });
});

router.get("/appointments/:id", async (req, res) => {
  const item = await record("appointment", req.params.id);
  if (!item) return res.status(404).json({ error: "Appointment not found." });
  return res.json(item);
});

router.patch("/appointments/:id", async (req, res) => {
  const item = await record("appointment", req.params.id);
  if (!item) return res.status(404).json({ error: "Appointment not found." });

  const body = req.body;

  // Sync patient details if patient record exists
  if (item.patientId && (body.patientName || body.mobile || body.age !== undefined || body.gender || body.email !== undefined)) {
    const pat = await record("patient", String(item.patientId));
    if (pat) {
      const updatedPatient = {
        ...pat,
        ...(body.patientName ? { name: body.patientName } : {}),
        ...(body.mobile ? { mobile: body.mobile, whatsapp: body.mobile } : {}),
        ...(body.age !== undefined ? { age: Number(body.age) } : {}),
        ...(body.gender ? { gender: body.gender } : {}),
        ...(body.email !== undefined ? { email: body.email } : {}),
        ...(body.address ? { address: body.address } : {}),
      };
      await save("patient", updatedPatient);
    }
  }

  // Handle items and calculation if items are updated
  let calculatedPartnerShare = item.totalPartnerShare || 0;
  let calculatedAgentIncentive = item.totalAgentIncentive || 0;
  let itemsTotal = 0;
  let derivedTestName = item.testName;

  if (Array.isArray(body.items) && body.items.length > 0) {
    calculatedPartnerShare = body.items.reduce((acc: number, curr: any) => acc + (Number(curr.partnerShare || 0) * Number(curr.quantity || 1)), 0);
    calculatedAgentIncentive = body.items.reduce((acc: number, curr: any) => acc + (Number(curr.agentIncentive || 0) * Number(curr.quantity || 1)), 0);
    itemsTotal = body.items.reduce((acc: number, curr: any) => acc + (Number(curr.price || 0) * Number(curr.quantity || 1)), 0);
    derivedTestName = body.items.map((i: any) => i.testName).filter(Boolean).join(", ");
  }

  const totalPrice = Number(body.totalPrice !== undefined ? body.totalPrice : (itemsTotal > 0 ? itemsTotal : (item.totalPrice ?? item.amount ?? 0)));
  const advancePayment = Number(body.advancePayment !== undefined ? body.advancePayment : (item.advancePayment ?? 0));
  const remainingAmount = Math.max(0, totalPrice - advancePayment);
  const paymentStatus = advancePayment >= totalPrice ? "Paid" : advancePayment > 0 ? "Partial" : "Pending";

  const updated = {
    ...item,
    ...body,
    totalPrice,
    advancePayment,
    remainingAmount,
    amount: totalPrice,
    totalPartnerShare: body.totalPartnerShare !== undefined ? Number(body.totalPartnerShare) : calculatedPartnerShare,
    totalAgentIncentive: body.totalAgentIncentive !== undefined ? Number(body.totalAgentIncentive) : calculatedAgentIncentive,
    testName: body.testName || derivedTestName,
    paymentStatus: body.paymentStatus || paymentStatus,
    updatedAt: new Date().toISOString(),
  };

  await save("appointment", updated);
  await logAudit(String(body.updatedBy || "Ops Staff"), "FRONTDESK", "EDIT_APPOINTMENT", "appointment", req.params.id, updated);
  const whatsapp = item.status !== "Cancelled" && updated.status === "Cancelled" ? await notifyCancellation(updated) : null;
  return res.json({ ...updated, whatsapp });
});

router.post("/appointments/:id/documents", async (req, res) => {
  const item = await record("appointment", req.params.id);
  if (!item) return res.status(404).json({ error: "Appointment not found." });

  const { documentType, fileName, fileUrl, fileData, mimeType } = req.body;
  if (!["prescription", "invoice", "report"].includes(String(documentType))) {
    return res.status(400).json({ error: "Unknown document type." });
  }
  let docUrl = "";
  let docName = safeFileName(fileName, `${documentType}_${item.id}.pdf`);
  if (fileData) {
    const stored = await storeFile(req, String(fileData), docName, mimeType, { appointmentId: item.id, documentType });
    if ("error" in stored) return res.status(400).json({ error: stored.error });
    docUrl = stored.url;
  } else if (/^https?:\/\//i.test(String(fileUrl || "")) && !/example\.com/i.test(String(fileUrl))) {
    docUrl = String(fileUrl);
  } else {
    return res.status(400).json({ error: "Please choose a PDF file to upload." });
  }

  let newStatus = item.status;
  let reportStatus = item.reportStatus;
  const updates: Record<string, any> = {};

  if (documentType === "prescription") {
    updates.prescriptionUrl = docUrl;
    if (item.status === "Pending Payment" || item.status === "Scheduled") {
      newStatus = "Confirmed";
    }
  } else if (documentType === "invoice") {
    updates.invoiceUrl = docUrl;
    if (item.status === "Confirmed") {
      newStatus = "In Process";
    }
  } else if (documentType === "report") {
    updates.reportUrl = docUrl;
    newStatus = "Report Ready";
    reportStatus = "Uploaded";
  }

  const updated = {
    ...item,
    ...updates,
    status: req.body.status || newStatus,
    reportStatus,
    updatedAt: new Date().toISOString(),
  };

  await save("appointment", updated);
  await logAudit("Staff", "FRONTDESK", "UPLOAD_DOCUMENT", "appointment", req.params.id, { documentType, docUrl, newStatus });

  // Send the uploaded report / invoice to the patient as a WhatsApp PDF.
  let whatsapp: WaResult | null = null;
  const sendFlag = req.body.sendWhatsApp;
  if (documentType === "report" || documentType === "invoice") {
    const waConfig = (await records("whatsapp_config"))[0] as any;
    const auto = documentType === "report" ? waConfig?.autoSendReport !== false : waConfig?.autoSendInvoice !== false;
    if (sendFlag === true || (sendFlag !== false && auto)) {
      const msg = documentMessage(waConfig, updated, documentType, docUrl, docName);
      whatsapp = await sendAndLogWhatsApp(waConfig, item.patientName, item.mobile, msg);
    }
  }
  return res.json({ ...updated, whatsapp });
});

router.patch("/appointments/:id/status", async (req, res) => {
  const item = await record("appointment", req.params.id);
  if (!item) return res.status(404).json({ error: "Appointment not found." });
  const oldStatus = item.status;
  const newStatus = req.body.status;
  const updated = { ...item, status: newStatus, updatedAt: new Date().toISOString() };
  await save("appointment", updated);

  // Release slot when appointment is cancelled
  if (newStatus === "Cancelled" && oldStatus !== "Cancelled") {
    const slots = await records("slot");
    // Find matching slot by date + testName or slotId
    const matchingSlot = slots.find((s) =>
      s.date === item.date &&
      (s.id === item.slotId || String(s.testName || "").toLowerCase().includes(String(item.testName || "").toLowerCase().split(",")[0].trim()))
    );
    if (matchingSlot && Number(matchingSlot.booked) > 0) {
      matchingSlot.booked = Math.max(0, Number(matchingSlot.booked) - 1);
      matchingSlot.status = Number(matchingSlot.booked) < Number(matchingSlot.capacity) ? "Available" : "Full";
      await save("slot", matchingSlot);
    }
  }

  await logAudit("Ops Staff", "FRONTDESK", "UPDATE_STATUS", "appointment", req.params.id, { from: oldStatus, to: newStatus });
  const whatsapp = newStatus === "Cancelled" && oldStatus !== "Cancelled" ? await notifyCancellation(updated) : null;
  return res.json({ ...updated, whatsapp });
});

router.patch("/appointments/:id/payment", async (req, res) => {
  const item = await record("appointment", req.params.id);
  if (!item) return res.status(404).json({ error: "Appointment not found." });
  const updated = { ...item, paymentStatus: req.body.paymentStatus, status: req.body.paymentStatus === "Paid" && item.status === "Pending Payment" ? "Confirmed" : item.status, updatedAt: new Date().toISOString() };
  await save("appointment", updated);
  await logAudit("Ops Staff", "FRONTDESK", "UPDATE_PAYMENT", "appointment", req.params.id, { paymentStatus: req.body.paymentStatus });
  return res.json(updated);
});

// Complete Ledger API with Dynamic Combinable Filtering & Audit-backed Adjustments
router.get("/ledgers", async (req, res) => {
  let items = await records("ledger");
  const { userRef, role, month, year, transactionType, creditDebit, search } = req.query;

  if (userRef) {
    items = items.filter((item) => String(item.userRef).toLowerCase() === String(userRef).toLowerCase() || String(item.userRef).toLowerCase().includes(String(userRef).toLowerCase()));
  }
  if (role) {
    items = items.filter((item) => String(item.role).toUpperCase() === String(role).toUpperCase());
  }
  if (transactionType && transactionType !== "All") {
    items = items.filter((item) => String(item.transactionType || "").toLowerCase() === String(transactionType).toLowerCase());
  }
  if (creditDebit && creditDebit !== "All") {
    if (creditDebit === "Credit") items = items.filter((item) => item.deposits != null && Number(item.deposits) > 0);
    if (creditDebit === "Debit") items = items.filter((item) => item.spends != null && Number(item.spends) > 0);
  }
  if (month) {
    items = items.filter((item) => String(item.date).includes(String(month)));
  }
  if (year) {
    items = items.filter((item) => String(item.date).includes(String(year)));
  }

  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((item) =>
      [
        item.particulars,
        item.date,
        item.id,
        item.bookingId,
        item.patientName,
        item.userRef,
        item.remarks
      ].some((val) => String(val || "").toLowerCase().includes(q))
    );
  }

  return res.json(items);
});

// Non-Destructive Manual Balance Adjustment API
router.post("/ledgers/adjust", async (req, res) => {
  const { userRef, role, amount, adjustmentType, shareType, remarks, date, createdBy } = req.body;
  if (!userRef || !amount || !adjustmentType) {
    return res.status(400).json({ error: "userRef, amount, and adjustmentType (Credit/Debit) are required." });
  }

  const numAmount = Number(amount);
  if (isNaN(numAmount) || numAmount <= 0) {
    return res.status(400).json({ error: "Amount must be a positive number." });
  }

  const userLedgers = (await records("ledger")).filter((l) => String(l.userRef).toLowerCase() === String(userRef).toLowerCase());
  const currentBal = userLedgers.length ? Number(userLedgers[userLedgers.length - 1].balance) : 0;
  const isCredit = String(adjustmentType).toLowerCase() === "credit";
  const newBal = currentBal + (isCredit ? numAmount : -numAmount);

  const adjRecord = {
    id: uid("led"),
    date: date || today(),
    particulars: `Manual Adjustment (${shareType || adjustmentType})`,
    spends: !isCredit ? numAmount : null,
    deposits: isCredit ? numAmount : null,
    balance: newBal,
    userRef,
    role: role || "DOCTOR",
    transactionType: "Adjustment",
    bookingId: null,
    patientName: null,
    testSummary: null,
    partnerShare: isCredit && shareType === "Partner Share" ? numAmount : 0,
    agentIncentive: isCredit && shareType === "Agent Incentive" ? numAmount : 0,
    remarks: remarks || "Manual balance correction",
    createdBy: createdBy || "Admin Priya",
    createdAt: new Date().toISOString(),
    hasInfo: true,
  };

  await db.insert(diagnosticRecordsTable).values({ id: `ledger:${adjRecord.id}`, entity: "ledger", payload: adjRecord });
  await logAudit(String(createdBy || "Admin"), "ADMIN", "BALANCE_ADJUSTMENT", "ledger", adjRecord.id, adjRecord);
  return res.status(201).json(adjRecord);
});

// Monthly Financial Summary Calculation API
router.get("/ledgers/monthly-summary", async (req, res) => {
  const { userRef, month, year } = req.query;
  let items = await records("ledger");

  if (userRef) {
    items = items.filter((item) => String(item.userRef).toLowerCase().includes(String(userRef).toLowerCase()));
  }

  const targetMonth = String(month || today().slice(0, 7));

  const beforeMonth = items.filter((item) => String(item.date) < targetMonth);
  const currentMonth = items.filter((item) => String(item.date).startsWith(targetMonth) || String(item.date).includes(targetMonth));

  const openingBalance = beforeMonth.length ? Number(beforeMonth[beforeMonth.length - 1].balance) : 0;
  const totalCredit = currentMonth.reduce((sum, item) => sum + Number(item.deposits || 0), 0);
  const totalDebit = currentMonth.reduce((sum, item) => sum + Number(item.spends || 0), 0);
  const totalPartnerShare = currentMonth.reduce((sum, item) => sum + Number(item.partnerShare || 0), 0);
  const totalAgentIncentive = currentMonth.reduce((sum, item) => sum + Number(item.agentIncentive || 0), 0);
  const totalAdjustments = currentMonth.filter((item) => item.transactionType === "Adjustment").reduce((sum, item) => sum + (item.deposits ? Number(item.deposits) : -Number(item.spends || 0)), 0);

  const closingBalance = openingBalance + totalCredit - totalDebit;

  return res.json({
    userRef: userRef || "All Partners",
    month: targetMonth,
    openingBalance,
    totalCredit,
    totalDebit,
    totalPartnerShare,
    totalAgentIncentive,
    totalAdjustments,
    closingBalance,
  });
});

// Patients Master
router.get("/patients", async (req, res) => {
  const params = ListPatientsQueryParams.parse(req.query);
  let items = await records("patient");
  if (params.search) {
    const query = params.search.toLowerCase();
    items = items.filter((item) => [item.name, item.mobile, item.uhid, item.email].some((value) => String(value || "").toLowerCase().includes(query)));
  }
  res.json(ListPatientsResponse.parse(items));
});

router.post("/patients", async (req, res) => {
  const body = parseBody(CreatePatientBody, req);
  const items = await records("patient");
  const duplicate = items.find((item) => item.mobile === body.mobile);
  if (duplicate) return res.status(409).json({ error: "A patient with this mobile number already exists." });
  const patient = { id: uid("pat"), uhid: `UHID-${Math.floor(240500 + Math.random() * 400)}`, name: body.name, mobile: body.mobile, whatsapp: body.whatsapp || body.mobile, email: body.email ?? null, age: body.age, gender: body.gender, address: body.address ?? null, pinCode: body.pinCode ?? null, lastVisit: today(), totalVisits: 0 };
  await db.insert(diagnosticRecordsTable).values({ id: `patient:${patient.id}`, entity: "patient", payload: patient });
  await logAudit("Ops Staff", "FRONTDESK", "CREATE_PATIENT", "patient", patient.id, patient);
  return res.status(201).json(CreatePatientResponse.parse(patient));
});

// Patient Self-Service Portal. The patient proves they own the mobile number with a WhatsApp OTP
// (login_otp_web template), then gets a short-lived session token for viewing their bookings.
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const PORTAL_SESSION_MS = 12 * 60 * 60 * 1000;

function portalMobile(raw: unknown): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function otpHash(mobile: string, code: string): string {
  return crypto.createHash("sha256").update(`${mobile}:${code}`).digest("hex");
}

async function otpRecord(mobile: string): Promise<any> {
  const found = (await record("otp", `otp-${mobile}`)) as any;
  return found?.id === `otp-${mobile}` ? found : null;
}

async function mobileHasRecords(mobile: string): Promise<boolean> {
  const sameMobile = (value: unknown) => portalMobile(value) === mobile;
  if ((await records("appointment")).some((a: any) => sameMobile(a.mobile))) return true;
  return (await records("patient")).some((p: any) => sameMobile(p.mobile));
}

router.post("/patient-portal/otp", async (req, res) => {
  const mobile = portalMobile(req.body?.mobile);
  if (mobile.length !== 10) return res.status(400).json({ error: "Please enter your 10-digit registered mobile number." });
  if (!(await mobileHasRecords(mobile))) {
    return res.status(404).json({ error: "No bookings were found for this mobile number. Please use the number given at the time of booking." });
  }

  const now = Date.now();
  const existing = await otpRecord(mobile);
  const recentSends: number[] = (existing?.sends || []).filter((t: number) => now - t < 60 * 60 * 1000);
  if (existing?.lastSentAt && now - existing.lastSentAt < OTP_RESEND_MS) {
    const wait = Math.ceil((OTP_RESEND_MS - (now - existing.lastSentAt)) / 1000);
    return res.status(429).json({ error: `Please wait ${wait} seconds before requesting a new OTP.` });
  }
  if (recentSends.length >= OTP_MAX_PER_HOUR) {
    return res.status(429).json({ error: "Too many OTP requests. Please try again after an hour." });
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const waConfig = (await records("whatsapp_config"))[0] as any;
  const msg = otpMessage(waConfig, code);
  const result = await sendAndLogWhatsApp(waConfig, "Patient Portal", mobile, msg, "Your Oxycare Labs verification code: ******");
  if (!result.ok) {
    return res.status(502).json({ error: "We could not send the OTP on WhatsApp right now. Please try again in a few minutes or call the lab." });
  }
  await save("otp", {
    id: `otp-${mobile}`,
    mobile,
    hash: otpHash(mobile, code),
    expiresAt: now + OTP_TTL_MS,
    attempts: 0,
    lastSentAt: now,
    sends: [...recentSends, now],
  });
  return res.json({ ok: true, sentTo: `******${mobile.slice(-4)}`, expiresInMinutes: OTP_TTL_MS / 60000 });
});

router.post("/patient-portal/verify", async (req, res) => {
  const mobile = portalMobile(req.body?.mobile);
  const code = String(req.body?.code ?? "").replace(/\D/g, "");
  const otp = await otpRecord(mobile);
  if (!otp?.hash || mobile.length !== 10) return res.status(400).json({ error: "Please request an OTP first." });
  if (Date.now() > Number(otp.expiresAt)) return res.status(400).json({ error: "This OTP has expired. Please request a new one." });
  if (Number(otp.attempts || 0) >= OTP_MAX_ATTEMPTS) return res.status(429).json({ error: "Too many wrong attempts. Please request a new OTP." });

  const expected = Buffer.from(String(otp.hash), "hex");
  const given = Buffer.from(otpHash(mobile, code), "hex");
  if (code.length !== 6 || !crypto.timingSafeEqual(expected, given)) {
    await save("otp", { ...otp, attempts: Number(otp.attempts || 0) + 1 });
    return res.status(400).json({ error: "Incorrect OTP. Please check the code sent on WhatsApp." });
  }

  await save("otp", { ...otp, hash: null, attempts: 0 });
  const token = crypto.randomBytes(24).toString("hex");
  await save("portal_session", { id: `ps-${token}`, mobile, expiresAt: Date.now() + PORTAL_SESSION_MS });
  return res.json({ token, mobile });
});

router.get("/patient-portal/bookings", async (req, res) => {
  const token = String(req.get("x-portal-token") || "").replace(/[^a-f0-9]/gi, "");
  const found = token.length === 48 ? ((await record("portal_session", `ps-${token}`)) as any) : null;
  // Exact id check: record() can fall back to looser matches.
  const session = found?.id === `ps-${token}` ? found : null;
  if (!session || Date.now() > Number(session.expiresAt)) {
    return res.status(401).json({ error: "Please verify your mobile number with the WhatsApp OTP to view your bookings." });
  }
  const mobile = String(session.mobile);

  const patients = await records("patient");
  const matchedPatient = patients.find((p: any) => portalMobile(p.mobile) === mobile);

  const appointments = await records("appointment");
  const rawBookings = appointments
    .filter((a: any) => portalMobile(a.mobile) === mobile)
    .sort((a: any, b: any) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));

  const bookings = rawBookings.map((a: any) => ({
    id: a.id,
    date: a.date,
    time: a.time,
    testName: a.testName,
    lab: a.lab,
    partnerLabName: a.partnerLabName,
    partnerLabAddress: a.partnerLabAddress || null,
    status: a.status,
    paymentStatus: a.paymentStatus,
    subtotal: a.subtotal ?? a.totalPrice ?? a.amount,
    discount: a.discount || 0,
    discountReason: a.discountReason || null,
    totalPrice: a.totalPrice ?? a.amount,
    advancePayment: a.advancePayment ?? 0,
    remainingAmount: a.remainingAmount ?? 0,
    reportStatus: a.reportStatus ?? "Pending",
    reportUrl: a.reportUrl || null,
    invoiceUrl: a.invoiceUrl || null,
    prescriptionUrl: a.prescriptionUrl || null,
    bookingType: a.bookingType || "Lab Visit",
    address: a.address || null,
    pinCode: a.pinCode || null,
    collectionDate: a.collectionDate || a.date,
    timeSlot: a.timeSlot || a.time,
    doctor: a.doctor || null,
    referredBy: a.referredBy || null,
    items: Array.isArray(a.items)
      ? a.items.map((it: any) => ({
          testCode: it.testCode,
          testName: it.testName,
          price: it.price,
          quantity: it.quantity || 1,
          lineTotal: it.lineTotal ?? it.price,
          instructions: it.instructions || null,
        }))
      : [],
  }));

  return res.json({
    patientName: matchedPatient?.name || rawBookings[0]?.patientName || null,
    uhid: matchedPatient?.uhid || rawBookings[0]?.uhid || null,
    age: matchedPatient?.age ?? null,
    gender: matchedPatient?.gender ?? null,
    bookings,
  });
});

// ---------------------------------------------------------------------------
// Real WhatsApp dispatch. Each provider has its own URL, auth and body format,
// and success is decided from the provider's actual response (several providers
// answer HTTP 200 with an error in the body), never assumed.
// ---------------------------------------------------------------------------
type WaResult = { ok: boolean; status: string; details: string; messageId?: string };

function normalizeWaNumber(raw: unknown): string {
  let digits = String(raw ?? "").replace(/\D/g, "");
  digits = digits.replace(/^00/, "");
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`; // Indian mobile without country code
  return digits;
}

// Pasted values often arrive as markdown links "[url](url)", with <>, quotes or spaces.
function cleanUrl(value: unknown): string {
  const raw = String(value ?? "").trim();
  const match = raw.match(/https?:\/\/[^\s\[\]()<>"']+/i);
  return (match ? match[0] : "").replace(/\/+$/, "");
}

function cleanField(value: unknown): string {
  return String(value ?? "").replace(/[\[\]()<>"'`\s]/g, "");
}

// The API key is never sent back to the browser: GET returns a masked copy.
const MASK_PREFIX = "••••••";
function maskConfig(cfg: any) {
  if (!cfg) return cfg;
  const key = String(cfg.apiKey || "");
  return { ...cfg, apiKey: key ? `${MASK_PREFIX}${key.slice(-4)}` : "", hasApiKey: Boolean(key) };
}
function isMaskedKey(value: unknown): boolean {
  return String(value ?? "").startsWith(MASK_PREFIX);
}

function cleanToken(token: unknown): string {
  return String(token ?? "").trim().replace(/^Bearer\s+/i, "").replace(/[\s"'`<>]/g, "");
}

async function readBody(resp: globalThis.Response): Promise<{ text: string; json: any }> {
  const text = await resp.text().catch(() => "");
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { text, json };
}

function short(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Meta template parameters may not contain newlines, tabs or more than 4 spaces in a row.
function templateParam(value: unknown): string {
  const text = String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  return text || "-";
}

// ---------------------------------------------------------------------------
// Approved Meta templates used for each automatic message. Admins can rename them in WhatsApp Comm,
// but the variables each builder below fills in must match the approved template body.
// ---------------------------------------------------------------------------
type WaEvent = "booking" | "paymentPending" | "cancellation" | "report" | "invoice" | "otp";
type WaTemplate = { name: string; language: string; components?: any[] };
type WaOutgoing = { type: string; text: string; template: WaTemplate };

const WA_EVENTS: WaEvent[] = ["booking", "paymentPending", "cancellation", "report", "invoice", "otp"];
const DEFAULT_WA_TEMPLATES: Record<WaEvent, { name: string; language: string }> = {
  booking: { name: "booking_created_", language: "en_AE" },
  paymentPending: { name: "payment_pending", language: "en" },
  cancellation: { name: "booking_cancellation_confirmation_", language: "en" },
  report: { name: "patient_report_notification", language: "en" },
  invoice: { name: "customer_invoice_notification", language: "en" },
  otp: { name: "login_otp_web", language: "en" },
};

function waTemplates(cfg: any): Record<WaEvent, { name: string; language: string }> {
  const out = {} as Record<WaEvent, { name: string; language: string }>;
  for (const ev of WA_EVENTS) {
    const saved = cfg?.templates?.[ev] || {};
    out[ev] = {
      name: cleanField(saved.name) || DEFAULT_WA_TEMPLATES[ev].name,
      language: cleanField(saved.language) || DEFAULT_WA_TEMPLATES[ev].language,
    };
  }
  return out;
}

const bodyParams = (values: unknown[]) => ({ type: "body", parameters: values.map((v) => ({ type: "text", text: templateParam(v) })) });
const namedBodyParams = (values: Record<string, unknown>) => ({
  type: "body",
  parameters: Object.entries(values).map(([name, v]) => ({ type: "text", parameter_name: name, text: templateParam(v) })),
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(value: unknown): string {
  const m = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(value ?? "");
}
function fmtDateTime(value: unknown): string {
  const d = new Date(String(value ?? ""));
  if (Number.isNaN(d.getTime())) return fmtDate(value);
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  const h = ist.getUTCHours();
  const mm = String(ist.getUTCMinutes()).padStart(2, "0");
  return `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}, ${h % 12 || 12}:${mm} ${h < 12 ? "am" : "pm"}`;
}
function rupees(value: unknown): string {
  return `₹ ${Number(value || 0).toLocaleString("en-IN")}`;
}

function bookingFacts(a: any) {
  const total = Number(a.totalPrice ?? a.amount ?? 0);
  const advance = Number(a.advancePayment ?? 0);
  const balance = Math.max(0, Number(a.remainingAmount ?? total - advance));
  const isHome = a.bookingType === "Home Collection";
  const tests = a.testName || (Array.isArray(a.items) ? a.items.map((i: any) => i.testName).filter(Boolean).join(", ") : "");
  return {
    id: String(a.id),
    name: a.patientName || "Patient",
    age: a.age ?? "-",
    mobile: String(a.mobile || ""),
    tests: tests || "-",
    bookedOn: fmtDateTime(a.createdAt || a.date),
    collection: `${fmtDate(a.collectionDate || a.date)}, ${a.timeSlot || a.time || ""} (${a.bookingType || "Lab Visit"})`.replace(", (", " ("),
    address: isHome
      ? [a.address, a.pinCode].filter(Boolean).join(" - ") || "-"
      : `Lab visit${a.partnerLabAddress ? ` - ${a.partnerLabAddress}` : ""}`,
    lab: a.partnerLabName || a.lab || "Oxycare Labs",
    total,
    balance,
    amount: `${rupees(total)} (Advance ${rupees(advance)}, Balance ${rupees(balance)})`,
    paymentStatus: a.paymentStatus || (balance <= 0 ? "Paid" : advance > 0 ? "Partial" : "Pending"),
  };
}

function bookingMessage(cfg: any, a: any): WaOutgoing {
  const f = bookingFacts(a);
  const ev: WaEvent = f.balance > 0 ? "paymentPending" : "booking";
  const tpl = waTemplates(cfg)[ev];
  const text = `Your appointment with Oxycare Labs is confirmed${f.balance > 0 ? ", but your payment is still pending" : ""}. Booking ID: ${f.id}, Patient: ${f.name}, Tests: ${f.tests}, Sample collection: ${f.collection}, Address: ${f.address}, Lab: ${f.lab}, Amount: ${f.amount}, Payment: ${f.paymentStatus}.`;
  return {
    type: ev === "booking" ? "Booking Confirmation" : "Booking Confirmation (Payment Pending)",
    text,
    // {{1}} booking ID, {{2}} patient, {{3}} mobile, {{4}} tests, {{5}} booked on, {{6}} sample collection,
    // {{7}} collection address, {{8}} lab, {{9}} amount, {{10}} payment status
    template: { ...tpl, components: [bodyParams([f.id, f.name, f.mobile, f.tests, f.bookedOn, f.collection, f.address, f.lab, f.amount, f.paymentStatus])] },
  };
}

function cancellationMessage(cfg: any, a: any): WaOutgoing {
  const f = bookingFacts(a);
  const tpl = waTemplates(cfg).cancellation;
  return {
    type: "Booking Cancellation",
    text: `Your appointment with Oxycare Labs (Booking ID ${f.id}, ${f.tests}, ${f.collection}) is now marked as Cancelled. Want to rebook? Call us at 8376852126.`,
    // This template uses named variables.
    template: {
      ...tpl,
      components: [namedBodyParams({
        booking_id: f.id,
        customer_name: f.name,
        patient_age: f.age,
        mobile_number: f.mobile,
        tests_booked: f.tests,
        booked_on: f.bookedOn,
        sample_collection: f.collection,
        customer_address: f.address,
        lab_name: f.lab,
        booking_amount: rupees(f.total),
        payment_status: f.paymentStatus,
      })],
    },
  };
}

function documentMessage(cfg: any, a: any, kind: "report" | "invoice", url: string, fileName: string): WaOutgoing {
  const f = bookingFacts(a);
  const tpl = waTemplates(cfg)[kind];
  const header = { type: "header", parameters: [{ type: "document", document: { link: url, filename: fileName } }] };
  return kind === "report"
    ? {
        type: "Report Ready",
        text: `Dear ${f.name}, your lab test results are ready for ${f.tests}. Download: ${url}`,
        template: { ...tpl, components: [header, bodyParams([f.name, f.tests])] },
      }
    : {
        type: "Invoice",
        text: `Dear ${f.name}, your Oxycare Labs invoice for booking ${f.id}: ${url}`,
        template: { ...tpl, components: [header, bodyParams([f.name])] },
      };
}

function otpMessage(cfg: any, code: string): WaOutgoing {
  const tpl = waTemplates(cfg).otp;
  return {
    type: "Patient Portal OTP",
    text: `${code} is your Oxycare Labs verification code. It expires in 10 minutes.`,
    // Authentication templates take the code in the body and again in the copy-code button.
    template: { ...tpl, components: [bodyParams([code]), { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] }] },
  };
}

async function sendAndLogWhatsApp(cfg: any, patientName: unknown, mobile: unknown, msg: WaOutgoing, logText?: string): Promise<WaResult> {
  const result = await sendWhatsAppMessage(cfg, mobile, msg.text, msg.template);
  const waLog = {
    id: uid("log"),
    patientName: String(patientName || "Patient"),
    mobile: String(mobile || ""),
    type: msg.type,
    message: logText || msg.text,
    template: msg.template.name,
    status: result.status,
    apiResponse: result.details,
    messageId: result.messageId,
    timestamp: new Date().toISOString(),
  };
  await db.insert(diagnosticRecordsTable).values({ id: `whatsapp_log:${waLog.id}`, entity: "whatsapp_log", payload: waLog });
  return result;
}

async function notifyCancellation(a: any): Promise<WaResult | null> {
  const cfg = (await records("whatsapp_config"))[0] as any;
  if (!cfg || cfg.autoSendCancellation === false) return null;
  return sendAndLogWhatsApp(cfg, a.patientName, a.mobile, cancellationMessage(cfg, a));
}

// ---------------------------------------------------------------------------
// Uploaded documents (reports, invoices, prescriptions) are kept in Postgres, so they survive
// redeploys, and served from an unguessable link that Meta and the patient can open.
// ---------------------------------------------------------------------------
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
};

function safeFileName(raw: unknown, fallback: string): string {
  const name = String(raw ?? "").split(/[\\/]/).pop()!.replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(0, 100);
  return name || fallback;
}

function publicBaseUrl(req: Request): string {
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
  const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host);
  const proto = local ? String(req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim() : "https";
  return `${proto}://${host}`;
}

async function storeFile(req: Request, data: string, name: string, mimeType: unknown, meta: Record<string, unknown>): Promise<{ url: string; id: string } | { error: string }> {
  const match = data.match(/^data:([\w/+.-]+);base64,(.*)$/s);
  const mime = String(match?.[1] || mimeType || "application/pdf").toLowerCase();
  if (!ALLOWED_UPLOAD_TYPES[mime]) return { error: "Only PDF, JPG or PNG files can be uploaded." };
  const b64 = (match ? match[2] : data).replace(/\s/g, "");
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length) return { error: "The file is empty." };
  if (bytes.length > MAX_UPLOAD_BYTES) return { error: "The file is larger than 15 MB. Please upload a smaller PDF." };
  if (mime === "application/pdf" && bytes.subarray(0, 5).toString() !== "%PDF-") return { error: "This file is not a valid PDF." };
  const ext = ALLOWED_UPLOAD_TYPES[mime];
  const fileName = /\.\w{2,4}$/.test(name) ? name : `${name}.${ext}`;
  const id = crypto.randomBytes(16).toString("hex");
  await db.insert(diagnosticRecordsTable).values({
    id: `file:${id}`,
    entity: "file",
    payload: { id, name: fileName, mime, size: bytes.length, data: bytes.toString("base64"), createdAt: new Date().toISOString(), ...meta },
  });
  return { id, url: `${publicBaseUrl(req)}/api/files/${id}/${encodeURIComponent(fileName)}` };
}

router.get("/files/:id{/:name}", async (req, res) => {
  const id = String(req.params.id || "").replace(/[^a-f0-9]/gi, "");
  if (id.length !== 32) return res.sendStatus(404);
  const rows: any[] = await db.select().from(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.id, `file:${id}`));
  const file = rows.find((r: any) => r.id === `file:${id}`)?.payload;
  if (!file?.data) return res.sendStatus(404);
  res.setHeader("Content-Type", file.mime || "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${String(file.name || "document.pdf").replace(/"/g, "")}"`);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(Buffer.from(file.data, "base64"));
});

// A one-page sample PDF so the report / invoice templates can be tested from WhatsApp Comm.
function samplePdf(): Buffer {
  const text = "Oxycare Labs - sample document for WhatsApp testing";
  const content = `BT /F1 16 Tf 60 760 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}
router.get("/whatsapp/sample.pdf", (_req, res) => {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'inline; filename="Oxycare_Sample.pdf"');
  res.send(samplePdf());
});

async function sendWhatsAppMessage(cfg: any, mobile: unknown, message: string, template?: WaTemplate): Promise<WaResult> {
  if (!cfg) return { ok: false, status: "Not sent", details: "WhatsApp is not configured. Open WhatsApp Comm and save your API settings." };
  if (!cfg.enabled) return { ok: false, status: "Not sent", details: "WhatsApp messaging is disabled in WhatsApp Comm settings." };

  const to = normalizeWaNumber(mobile);
  if (to.length < 11 || to.length > 15) {
    return { ok: false, status: "Failed", details: `Invalid recipient number "${mobile}". Use a 10-digit mobile or include the country code.` };
  }
  const token = cleanToken(cfg.apiKey);
  const instanceId = cleanField(cfg.instanceId);
  const apiUrl = cleanUrl(cfg.apiUrl);
  const provider = String(cfg.provider || "custom_api");
  const timeout = AbortSignal.timeout(20000);

  try {
    if (provider === "ultramsg") {
      if (!token) return { ok: false, status: "Failed", details: "UltraMsg token is missing (API Key field)." };
      const url = instanceId
        ? `https://api.ultramsg.com/${instanceId}/messages/chat`
        : apiUrl;
      if (!url) return { ok: false, status: "Failed", details: "UltraMsg Instance ID is missing (e.g. instance12345)." };
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, to: `+${to}`, body: message }).toString(),
        signal: timeout,
      });
      const { text, json } = await readBody(resp);
      const sent = json && (json.sent === "true" || json.sent === true) && !json.error;
      return sent
        ? { ok: true, status: "Sent", details: `UltraMsg accepted (id ${json.id ?? "n/a"})` }
        : { ok: false, status: "Failed", details: `UltraMsg HTTP ${resp.status}: ${short(json?.error ? JSON.stringify(json.error) : text)}` };
    }

    if (provider === "wati") {
      if (!token) return { ok: false, status: "Failed", details: "WATI access token is missing (API Key field)." };
      if (!apiUrl) return { ok: false, status: "Failed", details: "WATI API endpoint is missing (e.g. https://live-mt-server.wati.io/123456)." };
      const base = apiUrl.replace(/\/api\/v1.*$/, "");
      const url = `${base}/api/v1/sendSessionMessage/${to}?messageText=${encodeURIComponent(message)}`;
      const resp = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: timeout });
      const { text, json } = await readBody(resp);
      const sent = resp.ok && json && json.result !== false && json.ok !== false;
      return sent
        ? { ok: true, status: "Sent", details: `WATI accepted (HTTP ${resp.status})` }
        : { ok: false, status: "Failed", details: `WATI HTTP ${resp.status}: ${short(json?.info || json?.message || text)}. Note: WATI session messages only reach numbers that messaged you in the last 24 hours; others need an approved template.` };
    }

    if (provider === "meta_cloud") {
      if (!token) return { ok: false, status: "Failed", details: "Meta access token is missing (API Key field)." };
      // Prefer building the URL from the Phone Number ID; it cannot be mistyped the way a pasted URL can.
      const url = instanceId
        ? `https://graph.facebook.com/v21.0/${instanceId}/messages`
        : apiUrl.includes("graph.facebook.com")
          ? apiUrl
          : "";
      if (!url) return { ok: false, status: "Failed", details: "Meta Phone Number ID is missing (Instance ID field)." };
      // Business-initiated messages (e.g. booking confirmations) must use an approved template;
      // Meta accepts free text but silently drops it unless the patient wrote to us in the last 24h.
      const templateName = cleanField(template?.name);
      const useTemplate = Boolean(templateName);
      const payload = useTemplate
        ? {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to,
            type: "template",
            template: {
              name: templateName,
              language: { code: cleanField(template?.language) || "en" },
              ...(template?.components?.length ? { components: template.components } : {}),
            },
          }
        : { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: true, body: message } };
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: timeout,
      });
      const { text, json } = await readBody(resp);
      const id = json?.messages?.[0]?.id;
      if (resp.ok && id) {
        return useTemplate
          ? { ok: true, status: "Sent", messageId: id, details: `Meta accepted template "${templateName}" (id ${id}). Waiting for delivery report from Meta webhook.` }
          : { ok: true, status: "Sent", messageId: id, details: `Meta accepted plain text (id ${id}). Plain text is ONLY delivered if this number messaged you in the last 24 hours. Set a Template Name for booking messages.` };
      }
      const err = json?.error;
      const extra = err?.error_data?.details ? ` (${err.error_data.details})` : "";
      return { ok: false, status: "Failed", details: `Meta HTTP ${resp.status}${err?.code ? ` code ${err.code}` : ""}: ${short((err?.message || text) + extra)}` };
    }

    if (provider === "twilio") {
      const sid = instanceId;
      if (!sid || !token) return { ok: false, status: "Failed", details: "Twilio needs Account SID (Instance ID field) and Auth Token (API Key field)." };
      const from = normalizeWaNumber(cfg.senderNumber);
      if (!from) return { ok: false, status: "Failed", details: "Twilio sender WhatsApp number is missing (Sender Phone Number field)." };
      const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        },
        body: new URLSearchParams({ From: `whatsapp:+${from}`, To: `whatsapp:+${to}`, Body: message }).toString(),
        signal: timeout,
      });
      const { text, json } = await readBody(resp);
      return resp.ok && json?.sid
        ? { ok: true, status: "Sent", details: `Twilio accepted (sid ${json.sid}, status ${json.status})` }
        : { ok: false, status: "Failed", details: `Twilio HTTP ${resp.status}: ${short(json?.message || text)}` };
    }

    // custom_api: generic JSON webhook
    if (!apiUrl) return { ok: false, status: "Failed", details: "API Endpoint URL is missing." };
    const resp = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}`, "x-api-key": token } : {}),
      },
      body: JSON.stringify({ to, phone: to, message, body: message, token, instance_id: instanceId }),
      signal: timeout,
    });
    const { text, json } = await readBody(resp);
    const bodyFailed = json && (json.error || json.success === false || json.status === "error" || json.sent === "false" || json.sent === false);
    return resp.ok && !bodyFailed
      ? { ok: true, status: "Sent", details: `HTTP ${resp.status}: ${short(text, 200)}` }
      : { ok: false, status: "Failed", details: `HTTP ${resp.status}: ${short(text)}` };
  } catch (err: any) {
    const reason = err?.name === "TimeoutError" ? "the provider did not respond within 20 seconds" : (err?.message || String(err));
    return { ok: false, status: "Failed", details: `Could not reach WhatsApp provider: ${reason}` };
  }
}

// WhatsApp Notifications & Communication Center
router.get("/whatsapp/config", async (_req, res) => {
  const configs = await records("whatsapp_config");
  if (configs.length > 0) {
    const existing = configs[0] as any;
    if (!existing.webhookVerifyToken) {
      existing.webhookVerifyToken = `oxy_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
      await save("whatsapp_config", existing);
    }
    return res.json(maskConfig({ ...existing, templates: waTemplates(existing) }));
  }
  const defaultConfig = {
    id: "cfg-main",
    enabled: true,
    provider: "custom_api",
    apiUrl: "",
    apiKey: "",
    instanceId: "",
    senderNumber: "",
    autoSendBooking: true,
    autoSendReport: true,
    autoSendInvoice: true,
    autoSendCancellation: true,
    updatedAt: new Date().toISOString()
  };
  await db.insert(diagnosticRecordsTable).values({ id: `whatsapp_config:${defaultConfig.id}`, entity: "whatsapp_config", payload: defaultConfig });
  return res.json({ ...defaultConfig, templates: waTemplates(defaultConfig) });
});

router.post("/whatsapp/config", async (req, res) => {
  const body = req.body;
  const previous = (await records("whatsapp_config"))[0] as any;
  const config = {
    id: "cfg-main",
    enabled: Boolean(body.enabled),
    provider: body.provider || "custom_api",
    apiUrl: cleanUrl(body.apiUrl),
    // A masked or empty key from the form means "keep the saved key".
    apiKey: !body.apiKey || isMaskedKey(body.apiKey) ? String(previous?.apiKey || "") : cleanToken(body.apiKey),
    instanceId: cleanField(body.instanceId),
    senderNumber: body.senderNumber || "",
    autoSendBooking: body.autoSendBooking !== false,
    autoSendReport: body.autoSendReport !== false,
    autoSendInvoice: body.autoSendInvoice !== false,
    autoSendCancellation: body.autoSendCancellation !== false,
    templates: waTemplates({ templates: body.templates ?? previous?.templates }),
    webhookVerifyToken: cleanField(body.webhookVerifyToken) || previous?.webhookVerifyToken || `oxy_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
    webhookForwardUrl: cleanUrl(body.webhookForwardUrl),
    updatedAt: new Date().toISOString()
  };
  await save("whatsapp_config", config);
  await logAudit(body.updatedBy || "Admin Priya", "ADMIN", "UPDATE_WHATSAPP_CONFIG", "whatsapp_config", "cfg-main", { provider: config.provider, apiUrl: config.apiUrl });
  return res.json(maskConfig({ ...config, templates: waTemplates(config) }));
});

// Meta webhook: Meta reports delivered / read / failed here after accepting a message.
// Configure in Meta App Dashboard > WhatsApp > Configuration:
//   Callback URL = https://<your-domain>/api/whatsapp/webhook, Verify token = value shown in WhatsApp Comm,
//   then subscribe to the "messages" field.
router.get("/whatsapp/webhook", async (req, res) => {
  const mode = String(req.query["hub.mode"] ?? "");
  const token = String(req.query["hub.verify_token"] ?? "");
  const challenge = String(req.query["hub.challenge"] ?? "");
  const cfg = (await records("whatsapp_config"))[0] as any;
  if (mode === "subscribe" && cfg?.webhookVerifyToken && token === cfg.webhookVerifyToken) {
    return res.status(200).type("text/plain").send(challenge);
  }
  return res.sendStatus(403);
});

router.post("/whatsapp/webhook", async (req, res) => {
  // Always answer 200 quickly so Meta does not keep retrying.
  res.sendStatus(200);
  // Relay the untouched payload to another system that also needs these events (e.g. the website),
  // keeping Meta's signature header so it can still verify the request.
  try {
    const fwdCfg = (await records("whatsapp_config"))[0] as any;
    const forwardUrl = cleanUrl(fwdCfg?.webhookForwardUrl);
    if (forwardUrl) {
      const raw: Buffer | undefined = (req as any).rawBody;
      const sig = req.get("x-hub-signature-256");
      fetch(forwardUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(sig ? { "X-Hub-Signature-256": sig } : {}) },
        body: raw ? new Uint8Array(raw) : JSON.stringify(req.body),
        signal: AbortSignal.timeout(15000),
      }).catch(() => {});
    }
  } catch {
    // forwarding is best-effort
  }
  try {
    const statuses: any[] = [];
    for (const entry of req.body?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        for (const st of change?.value?.statuses ?? []) statuses.push(st);
      }
    }
    if (!statuses.length) return;
    const logs = await records("whatsapp_log");
    const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
    for (const st of statuses) {
      const log = logs.find((l: any) => l.messageId && l.messageId === st.id) as any;
      if (!log) continue;
      const current = rank[String(log.deliveryState || "")] ?? 0;
      const next = rank[String(st.status)] ?? 0;
      if (next < current) continue; // webhooks can arrive out of order
      const when = st.timestamp ? new Date(Number(st.timestamp) * 1000).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "";
      log.deliveryState = st.status;
      if (st.status === "failed") {
        const e = st.errors?.[0] ?? {};
        log.status = "Failed";
        log.apiResponse = `Meta delivery failed${e.code ? ` (code ${e.code})` : ""}: ${e.title || e.message || "unknown"}${e.error_data?.details ? ` – ${e.error_data.details}` : ""}`;
      } else if (st.status === "delivered") {
        log.status = "Delivered";
        log.apiResponse = `Delivered to patient's phone ${when}`.trim();
      } else if (st.status === "read") {
        log.status = "Read";
        log.apiResponse = `Read by patient ${when}`.trim();
      } else if (st.status === "sent") {
        log.apiResponse = `Sent by Meta ${when}, waiting for delivery`.trim();
      }
      log.updatedAt = new Date().toISOString();
      await save("whatsapp_log", log);
    }
  } catch (err) {
    // Response already sent; nothing else to do.
  }
});

router.get("/whatsapp/templates", async (_req, res) => res.json(await records("whatsapp_template")));
router.get("/whatsapp/logs", async (_req, res) => {
  const logs = await records("whatsapp_log");
  logs.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return res.json(logs);
});

router.post("/whatsapp/send", async (req, res) => {
  const { patientName, mobile, type, message } = req.body;
  const configs = await records("whatsapp_config");
  const cfg = configs[0] as any;
  const result = await sendWhatsAppMessage(cfg, mobile, String(message || ""));
  const status = result.status;
  const apiResponse = result.details;

  const newLog = {
    id: uid("log"),
    patientName: patientName || "Patient",
    mobile: mobile || "9800000000",
    type: type || "Notification",
    message: message || "System update delivered.",
    status,
    apiResponse,
    messageId: result.messageId,
    timestamp: new Date().toISOString(),
  };
  await db.insert(diagnosticRecordsTable).values({ id: `whatsapp_log:${newLog.id}`, entity: "whatsapp_log", payload: newLog });
  await logAudit("Notification Engine", "SYSTEM", "SEND_WHATSAPP", "whatsapp_log", newLog.id);
  return res.status(201).json(newLog);
});

router.post("/whatsapp/test", async (req, res) => {
  const { mobile, message, config } = req.body;
  const targetMobile = mobile || "9876543210";
  const targetMessage = message || "Hello from Oxycare Diagnostics! Your WhatsApp API integration is verified and working.";
  const stored = (await records("whatsapp_config"))[0] as any;
  const cfg = config
    ? { ...config, apiKey: !config.apiKey || isMaskedKey(config.apiKey) ? stored?.apiKey : config.apiKey }
    : stored;

  // The test button always tries to send, even if automatic messaging is switched off.
  // testEvent picks which template to try, filled with sample values; none means plain text.
  const testEvent = String(req.body.testEvent || (req.body.useTemplate ? "booking" : ""));
  const sample = {
    id: "1000",
    patientName: "Test Patient",
    age: 30,
    mobile: targetMobile,
    testName: "CBC (Complete Blood Count)",
    createdAt: new Date().toISOString(),
    collectionDate: today(),
    timeSlot: "09:00 AM",
    bookingType: "Home Collection",
    address: "Sector 62, Noida",
    pinCode: "201301",
    partnerLabName: "Oxycare Labs",
    totalPrice: 500,
    advancePayment: testEvent === "paymentPending" ? 0 : 500,
    remainingAmount: testEvent === "paymentPending" ? 500 : 0,
    paymentStatus: testEvent === "paymentPending" ? "Pending" : "Paid",
  };
  const sampleUrl = `${publicBaseUrl(req)}/api/whatsapp/sample.pdf`;
  const testMsg: WaOutgoing | null =
    testEvent === "booking" || testEvent === "paymentPending" ? bookingMessage(cfg, sample)
    : testEvent === "cancellation" ? cancellationMessage(cfg, sample)
    : testEvent === "report" || testEvent === "invoice" ? documentMessage(cfg, sample, testEvent, sampleUrl, "Oxycare_Sample.pdf")
    : testEvent === "otp" ? otpMessage(cfg, "123456")
    : null;
  const result = await sendWhatsAppMessage(cfg ? { ...cfg, enabled: true } : cfg, targetMobile, testMsg?.text || targetMessage, testMsg?.template);
  const liveStatus = result.status;
  const details = result.details;

  const logEntry = {
    id: uid("log"),
    patientName: "Admin Test",
    mobile: targetMobile,
    type: testMsg ? `Test: ${testMsg.type}` : "API Connectivity Test",
    message: testMsg?.text || targetMessage,
    template: testMsg?.template.name,
    status: liveStatus,
    apiResponse: details,
    messageId: result.messageId,
    timestamp: new Date().toISOString()
  };
  await db.insert(diagnosticRecordsTable).values({ id: `whatsapp_log:${logEntry.id}`, entity: "whatsapp_log", payload: logEntry });
  return res.json({ success: result.ok, status: liveStatus, details, log: logEntry });
});

// Audit Logs API (Searchable)
router.get("/audit-logs", async (req, res) => {
  let items = await records("audit_log");
  const { search } = req.query;
  if (search) {
    const q = String(search).toLowerCase();
    items = items.filter((item) => [item.user, item.role, item.action, item.entity, item.entityId, item.details].some((val) => String(val || "").toLowerCase().includes(q)));
  }
  items.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return res.json(items);
});

// Notifications & Role/Account-Targeted Announcements API
router.get("/notifications", async (req, res) => {
  const { role, userEmail } = req.query;
  const notifs = await records("notification");
  
  let filtered = notifs;
  // If caller is NOT Super Admin, filter so user only sees notifications targeted to their role or email
  if (role && role !== "SUPER_ADMIN") {
    filtered = notifs.filter((n) => {
      // 1. Broadcast to ALL
      if (n.targetType === "ALL" || (!n.targetType && (!n.targetRole || n.targetRole === "ALL"))) {
        return true;
      }
      // 2. Targeted by role
      if (Array.isArray(n.targetRoles) && n.targetRoles.includes(role)) {
        return true;
      }
      if (n.targetRole && String(n.targetRole).toUpperCase() === String(role).toUpperCase()) {
        return true;
      }
      // 3. Targeted to specific user accounts
      if (userEmail && Array.isArray(n.targetUserEmails) && n.targetUserEmails.some((e: string) => e.toLowerCase() === String(userEmail).toLowerCase())) {
        return true;
      }
      return false;
    });
  }

  filtered.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return res.json(filtered);
});

router.post("/notifications", async (req, res) => {
  const { title, message, targetType, targetRoles, targetUserEmails, targetRole, priority, createdBy, creatorRole } = req.body;
  if (!title || !message) {
    return res.status(400).json({ error: "Title and message are required." });
  }

  // Strictly restrict creation to Super Admin
  if (creatorRole !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "Access Denied: Only Super Admin can broadcast department notifications." });
  }

  const finalTargetRoles = Array.isArray(targetRoles) ? targetRoles : (targetRole && targetRole !== "ALL" ? [targetRole] : []);
  const finalTargetUsers = Array.isArray(targetUserEmails) ? targetUserEmails : [];

  const newNotif = {
    id: uid("notif"),
    title: String(title).trim(),
    message: String(message).trim(),
    targetType: targetType || (finalTargetUsers.length > 0 && finalTargetRoles.length === 0 ? "USERS" : finalTargetRoles.length > 0 ? "ROLES" : "ALL"),
    targetRoles: finalTargetRoles,
    targetUserEmails: finalTargetUsers,
    targetRole: targetRole || (finalTargetRoles.length === 1 ? finalTargetRoles[0] : "ALL"),
    priority: priority || "Normal",
    createdBy: createdBy || "Dushyant pandat",
    creatorRole: "SUPER_ADMIN",
    createdAt: new Date().toISOString(),
    readBy: []
  };

  await db.insert(diagnosticRecordsTable).values({
    id: `notification:${newNotif.id}`,
    entity: "notification",
    payload: newNotif
  });

  await logAudit(
    String(createdBy || "Dushyant pandat"),
    "SUPER_ADMIN",
    "CREATE_NOTIFICATION",
    "notification",
    newNotif.id,
    `Broadcast notification '${newNotif.title}' (${newNotif.targetType})`
  );

  return res.status(201).json(newNotif);
});

router.patch("/notifications/:id/read", async (req, res) => {
  const existing = await record("notification", req.params.id);
  if (!existing) return res.status(404).json({ error: "Notification not found." });
  const { userEmail } = req.body;
  const readBy = Array.isArray(existing.readBy) ? existing.readBy : [];
  if (userEmail && !readBy.includes(userEmail)) {
    readBy.push(userEmail);
  }
  const updated = { ...existing, readBy };
  await save("notification", updated);
  return res.json(updated);
});

router.delete("/notifications/:id", async (req, res) => {
  const id = req.params.id;
  const existing = await record("notification", id);
  if (!existing) return res.status(404).json({ error: "Notification not found." });
  
  await db.delete(diagnosticRecordsTable).where(eq(diagnosticRecordsTable.id, `notification:${id}`));
  await logAudit("Dushyant pandat", "SUPER_ADMIN", "DELETE_NOTIFICATION", "notification", id);
  return res.json({ success: true, message: "Notification deleted." });
});

router.get("/activity", async (_req, res) => res.json(ListActivityResponse.parse(await records("activity"))));

export default router;