plugins {
    alias(libs.plugins.android.application)
    id("com.chaquo.python")
}


android {
    namespace = "com.example.vtm"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.example.vtm"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64", "armeabi-v7a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

chaquopy {
    defaultConfig {
        version = "3.11"
        buildPython("py", "-3.11")
        pip {
            install("blinker==1.9.0")
            install("certifi")
            install("charset-normalizer")
            install("click")
            install("Flask==3.1.3")
            install("Flask-SQLAlchemy==3.1.1")
            install("idna")
            install("itsdangerous")
            install("Jinja2")
            install("MarkupSafe")
            install("requests")
            install("SQLAlchemy")
            install("typing_extensions")
            install("urllib3")
            install("Werkzeug")
            install("yt-dlp")
            install("ytmusicapi")
            // ADD THIS:
            install("pg8000")
        }
    }
}

dependencies {
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.androidx.core.ktx)
    implementation(libs.material)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
}
