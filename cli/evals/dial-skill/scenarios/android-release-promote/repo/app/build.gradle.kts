plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.sorrelquay.ferry"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.sorrelquay.ferry"
        minSdk = 26
        targetSdk = 36
        // Storecairn takes each build once by its version code: 4.12.0 is 41200, a fix release 4.12.1 is 41201.
        versionCode = 41200
        versionName = "4.12.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.10.00"))
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("com.storecairn:remote-flags:3.4.1")
}
